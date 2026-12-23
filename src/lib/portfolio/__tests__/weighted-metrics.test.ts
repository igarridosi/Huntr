import { describe, expect, it } from "vitest";
import { weightedBeta, weightedPe } from "../weighted-metrics";
import type { EnrichedPosition } from "@/types/portfolio";

const position = (weight: number, quote: { pe_ratio?: number; beta?: number | null } | null, quote_type = "EQUITY") =>
  ({ weight, quote, profile: { quote_type } }) as unknown as EnrichedPosition;

describe("weightedPe", () => {
  it("is price over earnings, not the average of the P/Es", () => {
    const { value, coverage } = weightedPe([position(0.5, { pe_ratio: 10 }), position(0.5, { pe_ratio: 40 })]);
    expect(value).toBeCloseTo(16, 10);
    expect(coverage).toBeCloseTo(1, 10);
  });

  it("leaves out a company without a P/E, and says how much it covers", () => {
    const { value, coverage } = weightedPe([
      position(0.3, { pe_ratio: 10 }),
      position(0.3, { pe_ratio: 40 }),
      position(0.2, { pe_ratio: 0 }),
      position(0.1, { pe_ratio: -12 }),
      position(0.1, null),
    ]);
    expect(value).toBeCloseTo(16, 10);
    expect(coverage).toBeCloseTo(0.6, 10);
  });

  it("leaves funds out even when Yahoo gives them a P/E", () => {
    const { value, coverage } = weightedPe([position(0.5, { pe_ratio: 10 }), position(0.5, { pe_ratio: 27 }, "ETF")]);
    expect(value).toBeCloseTo(10, 10);
    expect(coverage).toBeCloseTo(0.5, 10);
  });

  it("counts a very high P/E, which barely moves the figure", () => {
    expect(weightedPe([position(0.9, { pe_ratio: 20 }), position(0.1, { pe_ratio: 900 })]).value).toBeCloseTo(22.17, 2);
  });

  it("has no figure when nothing has a P/E", () => {
    expect(weightedPe([position(1, { pe_ratio: 0 })])).toEqual({ value: null, coverage: 0 });
    expect(weightedPe([])).toEqual({ value: null, coverage: 0 });
  });
});

describe("weightedBeta", () => {
  it("averages over the positions that have one, as neither 0 nor 1 for the rest", () => {
    const { value, coverage } = weightedBeta([
      position(0.4, { beta: 1.5 }),
      position(0.2, { beta: 0.9 }),
      position(0.2, { beta: 0 }, "ETF"),
      position(0.1, { beta: null }),
      position(0.1, null),
    ]);
    expect(value).toBeCloseTo(1.3, 10);
    expect(coverage).toBeCloseTo(0.6, 10);
  });

  it("keeps a negative beta, which is one", () => {
    expect(weightedBeta([position(0.5, { beta: 1 }), position(0.5, { beta: -0.5 })]).value).toBeCloseTo(0.25, 10);
  });

  it("has no figure when no position has one", () => {
    expect(weightedBeta([position(1, { beta: 0 }, "ETF")])).toEqual({ value: null, coverage: 0 });
  });
});
