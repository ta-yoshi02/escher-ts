import { describe, expect, it } from "vitest";
import { anyArgSmaller, ComponentImpl, recursiveImpl } from "../../src/components/component.js";
import { componentTerm, ifTerm, showTerm, type Term, varTerm } from "../../src/types/term.js";
import { tyBool, tyInt, tyList, typeVar } from "../../src/types/type.js";
import { type TermValue, valueBool, valueError, valueInt, valueList } from "../../src/types/value.js";
import { AscendRecSynthesizer } from "../../src/synthesis/ascendrec/synthesizer.js";
import { createLengthComponents } from "../helpers/length-fixture.js";

describe("ascendrec synthesizer", () => {
  it("synthesizes recursive length without oracle", () => {
    const { isNil, tail, zero, inc } = createLengthComponents();
    const env = new Map([
      ["isNil", isNil],
      ["tail", tail],
      ["zero", zero],
      ["inc", inc],
    ]);

    const examples: readonly (readonly [readonly TermValue[], TermValue])[] = [
      [[valueList([])], valueInt(0)],
      [[valueList([valueInt(4)])], valueInt(1)],
      [[valueList([valueInt(1), valueInt(2), valueInt(3)])], valueInt(3)],
    ];

    const synth = new AscendRecSynthesizer({
      maxCost: 10,
      searchSizeFactor: 3,
      timeoutMs: 10000,
      argListCompare: anyArgSmaller,
    });
    const result = synth.synthesize("length", [tyList(typeVar(0))], ["xs"], tyInt, env, examples);

    expect(result).not.toBeNull();
    expect(result?.program.cost).toBeLessThanOrEqual(10);

    const impl = recursiveImpl(result!.program.signature, env, anyArgSmaller, result!.program.body);
    expect(impl.executeEfficient([valueList([valueInt(8), valueInt(9)])])).toEqual(valueInt(2));
    expect(showTerm(result!.program.body)).toContain("if");
  });

  it("returns direct goal hit in only-forward mode", () => {
    const synth = new AscendRecSynthesizer({
      maxCost: 2,
      onlyForwardSearch: true,
      timeoutMs: 10000,
    });
    const examples: readonly (readonly [readonly TermValue[], TermValue])[] = [
      [[valueInt(1)], valueInt(1)],
      [[valueInt(2)], valueInt(2)],
    ];

    const result = synth.synthesize("id", [tyInt], ["x"], tyInt, new Map(), examples);
    expect(result).not.toBeNull();
    expect(result?.program.body).toEqual(varTerm("x"));
    expect(result?.program.cost).toBe(1);
  });

  it("does not prune known non-rec terms by reduction rules", () => {
    const incAlwaysReducible = new ComponentImpl(
      "inc",
      [tyInt],
      tyInt,
      (args) => {
        const x = args[0];
        return x?.tag === "int" ? valueInt(x.value + 1) : valueError;
      },
      true,
      () => true,
    );

    const synth = new AscendRecSynthesizer({
      maxCost: 3,
      timeoutMs: 10000,
      onlyForwardSearch: true,
    });
    const examples: readonly (readonly [readonly TermValue[], TermValue])[] = [
      [[valueInt(1)], valueInt(2)],
    ];

    const result = synth.synthesize("f", [tyInt], ["x"], tyInt, new Map([["inc", incAlwaysReducible]]), examples);
    expect(result).not.toBeNull();
  });

  it("can disable reduction rules", () => {
    const incAlwaysReducible = new ComponentImpl(
      "inc",
      [tyInt],
      tyInt,
      (args) => {
        const x = args[0];
        return x?.tag === "int" ? valueInt(x.value + 1) : valueError;
      },
      true,
      () => true,
    );

    const synth = new AscendRecSynthesizer({
      maxCost: 3,
      timeoutMs: 10000,
      onlyForwardSearch: true,
      useReductionRules: false,
    });
    const examples: readonly (readonly [readonly TermValue[], TermValue])[] = [
      [[valueInt(1)], valueInt(2)],
    ];

    const result = synth.synthesize("f", [tyInt], ["x"], tyInt, new Map([["inc", incAlwaysReducible]]), examples);
    expect(result).not.toBeNull();
  });

  it("does not prune known non-rec terms via external reduction rules map", () => {
    const incNoInternalRule = new ComponentImpl(
      "inc",
      [tyInt],
      tyInt,
      (args) => {
        const x = args[0];
        return x?.tag === "int" ? valueInt(x.value + 1) : valueError;
      },
      true,
      null,
    );
    const synth = new AscendRecSynthesizer({
      maxCost: 3,
      timeoutMs: 10000,
      onlyForwardSearch: true,
      useReductionRules: true,
    });
    const examples: readonly (readonly [readonly TermValue[], TermValue])[] = [
      [[valueInt(1)], valueInt(2)],
    ];
    const reductionRules = new Map<string, (args: readonly Term[]) => boolean>([
      ["inc", () => true],
    ]);

    const result = synth.synthesize("f", [tyInt], ["x"], tyInt, new Map([["inc", incNoInternalRule]]), examples, reductionRules);
    expect(result).not.toBeNull();
  });

  it("returns null immediately when timeout is reached", () => {
    const synth = new AscendRecSynthesizer({
      maxCost: 20,
      timeoutMs: 0,
    });
    const result = synth.synthesize("id", [tyInt], ["x"], tyInt, new Map(), [[[valueInt(1)], valueInt(1)]]);
    expect(result).toBeNull();
  });

  it("honors deleteAllErr toggle for all-error vectors", () => {
    const alwaysErr = new ComponentImpl("alwaysErr", [], tyInt, () => valueError);
    const examples: readonly (readonly [readonly TermValue[], TermValue])[] = [
      [[], valueError],
    ];

    const strictSynth = new AscendRecSynthesizer({
      maxCost: 1,
      onlyForwardSearch: true,
      deleteAllErr: true,
    });
    const strict = strictSynth.synthesize("f", [], [], tyInt, new Map([["alwaysErr", alwaysErr]]), examples);
    expect(strict).toBeNull();

    const relaxedSynth = new AscendRecSynthesizer({
      maxCost: 1,
      onlyForwardSearch: true,
      deleteAllErr: false,
    });
    const relaxed = relaxedSynth.synthesize("f", [], [], tyInt, new Map([["alwaysErr", alwaysErr]]), examples);
    expect(relaxed).not.toBeNull();
  });

  it("assigns cost 0 to passthrough recursive args by default and preserves standard mode", () => {
    const { isNil, tail } = createLengthComponents();
    const first = new ComponentImpl(
      "first",
      [tyList(tyInt)],
      tyInt,
      (args) => {
        const xs = args[0];
        return xs?.tag === "list" && xs.elems.length > 0 ? xs.elems[0]! : valueError;
      },
    );
    const add = new ComponentImpl(
      "add",
      [tyInt, tyInt],
      tyInt,
      (args) => {
        const a = args[0];
        const b = args[1];
        return a?.tag === "int" && b?.tag === "int" ? valueInt(a.value + b.value) : valueError;
      },
    );
    const env = new Map([
      ["isNil", isNil],
      ["tail", tail],
      ["first", first],
      ["add", add],
    ]);

    const examples: readonly (readonly [readonly TermValue[], TermValue])[] = [
      [[valueList([]), valueInt(10)], valueInt(10)],
      [[valueList([valueInt(3)]), valueInt(10)], valueInt(13)],
      [[valueList([valueInt(2), valueInt(5)]), valueInt(10)], valueInt(17)],
    ];

    const passthroughSynth = new AscendRecSynthesizer({
      maxCost: 6,
      searchSizeFactor: 3,
      timeoutMs: 10000,
      argListCompare: anyArgSmaller,
    });
    const ptResult = passthroughSynth.synthesize("sumWith", [tyList(tyInt), tyInt], ["xs", "base"], tyInt, env, examples);
    expect(ptResult).not.toBeNull();
    // sumWith(tail(@xs), @base) has cost 1 (call) + 2 (tail(@xs)) + 0 (passthrough @base) = 3 in passthrough mode vs 4 in standard mode.
    expect(showTerm(ptResult!.program.body)).toContain("sumWith(tail(@xs), @base)");

    const standardSynth = new AscendRecSynthesizer({
      maxCost: 8,
      searchSizeFactor: 3,
      timeoutMs: 10000,
      argListCompare: anyArgSmaller,
      recursiveArgCostMode: "standard",
    });
    const stdResult = standardSynth.synthesize("sumWith", [tyList(tyInt), tyInt], ["xs", "base"], tyInt, env, examples);
    expect(stdResult).not.toBeNull();
    expect(ptResult!.program.cost).toBeLessThan(stdResult!.program.cost);
  });

  it("returns valueError instead of throwing RangeError when recursiveImpl overflows the call stack", () => {
    const isZero = new ComponentImpl("isZero", [tyInt], tyBool, (args) => {
      const n = args[0];
      return n?.tag === "int" ? valueBool(n.value === 0) : valueError;
    });
    const dec = new ComponentImpl("dec", [tyInt], tyInt, (args) => {
      const n = args[0];
      return n?.tag === "int" ? valueInt(n.value - 1) : valueError;
    });
    const env = new Map([
      ["isZero", isZero],
      ["dec", dec],
    ]);
    const body: Term = ifTerm(
      componentTerm("isZero", [varTerm("n")]),
      varTerm("n"),
      componentTerm("countdown", [componentTerm("dec", [varTerm("n")])]),
    );
    const impl = recursiveImpl(
      { name: "countdown", argNames: ["n"], inputTypes: [tyInt], returnType: tyInt },
      env,
      anyArgSmaller,
      body,
      { maxRecursionDepth: Number.POSITIVE_INFINITY },
    );

    expect(impl.executeEfficient([valueInt(100000)])).toEqual(valueError);
    expect(impl.executeEfficient([valueInt(3)])).toEqual(valueInt(0));
  });

  it("rejects recursion deeper than the depth limit without caching the cut-off", () => {
    const isZero = new ComponentImpl("isZero", [tyInt], tyBool, (args) => {
      const n = args[0];
      return n?.tag === "int" ? valueBool(n.value === 0) : valueError;
    });
    const dec = new ComponentImpl("dec", [tyInt], tyInt, (args) => {
      const n = args[0];
      return n?.tag === "int" ? valueInt(n.value - 1) : valueError;
    });
    const env = new Map([
      ["isZero", isZero],
      ["dec", dec],
    ]);
    // walk(a, b) counts b down to 0, then a down to 0, one call per step.
    const body: Term = ifTerm(
      componentTerm("isZero", [varTerm("b")]),
      ifTerm(
        componentTerm("isZero", [varTerm("a")]),
        varTerm("a"),
        componentTerm("walk", [componentTerm("dec", [varTerm("a")]), varTerm("b")]),
      ),
      componentTerm("walk", [varTerm("a"), componentTerm("dec", [varTerm("b")])]),
    );
    const impl = recursiveImpl(
      { name: "walk", argNames: ["a", "b"], inputTypes: [tyInt, tyInt], returnType: tyInt },
      env,
      anyArgSmaller,
      body,
      { maxRecursionDepth: 10 },
    );

    // walk(5, 8) needs 15 nested calls and passes through walk(5, 0) on the way.
    expect(impl.executeEfficient([valueInt(5), valueInt(8)])).toEqual(valueError);
    // Evaluated on its own, walk(5, 0) needs 6 calls; the earlier cut-off must not be reused.
    expect(impl.executeEfficient([valueInt(5), valueInt(0)])).toEqual(valueInt(0));
  });
});
