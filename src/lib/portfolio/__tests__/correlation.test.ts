import { describe, expect, it } from "vitest";
import { analyzeCorrelation, pearson, type Closes } from "../correlation";

/** Closes from daily returns, one per weekday-free day index. */
function closes(returns: number[]): Closes {
  let price = 100;
  const out: Closes = [{ date: day(0), close: price }];
  returns.forEach((r, i) => {
    price *= 1 + r;
    out.push({ date: day(i + 1), close: price });
  });
  return out;
}
const day = (i: number) => new Date(Date.UTC(2025, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);

// Two independent "factors", deterministic: different frequencies are uncorrelated over whole cycles.
const N = 240;
const f1 = Array.from({ length: N }, (_, i) => 0.01 * Math.sin((2 * Math.PI * i) / 20));
const f2 = Array.from({ length: N }, (_, i) => 0.01 * Math.sin((2 * Math.PI * i) / 12));
const f3 = Array.from({ length: N }, (_, i) => 0.01 * Math.cos((2 * Math.PI * i) / 30));

describe("pearson", () => {
  it("is 1 in lockstep, -1 opposite, NaN without movement", () => {
    expect(pearson([1, 2, 3], [2, 4, 6])).toBeCloseTo(1);
    expect(pearson([1, 2, 3], [3, 2, 1])).toBeCloseTo(-1);
    expect(pearson([1, 1, 1], [1, 2, 3])).toBeNaN();
  });
});

describe("analyzeCorrelation", () => {
  it("counts independent positions of equal size and risk as that many bets", () => {
    const history = { A: closes(f1), B: closes(f2), C: closes(f3) };
    const r = analyzeCorrelation(["A", "B", "C"], { A: 1, B: 1, C: 1 }, history);
    expect(r.effectiveBets).toBeCloseTo(3, 1);
    expect(r.clusters).toEqual([]);
    expect(r.risks.reduce((s, p) => s + p.risk, 0)).toBeCloseTo(1, 9);
  });

  it("counts positions in lockstep as one bet, and groups them", () => {
    const history = { A: closes(f1), B: closes(f1.map((x) => x * 1.0001)), C: closes(f1.map((x) => x * 0.9999)) };
    const r = analyzeCorrelation(["A", "B", "C"], { A: 1, B: 1, C: 1 }, history);
    expect(r.effectiveBets).toBeCloseTo(1, 3);
    expect(r.clusters).toHaveLength(1);
    expect(r.clusters[0].weight).toBeCloseTo(1);
  });

  it("groups the pair that moves together, leaves the other alone, and orders the heatmap cluster first", () => {
    const twin = f1.map((x, i) => x + 0.002 * Math.sin(i));
    const history = { A: closes(f2), B: closes(f1), C: closes(twin) };
    const r = analyzeCorrelation(["A", "B", "C"], { A: 0.5, B: 0.3, C: 0.2 }, history);
    expect(r.clusters.map((c) => c.tickers)).toEqual([["B", "C"]]);
    expect(r.clusters[0].weight).toBeCloseTo(0.5);
    expect(r.loners).toEqual(["A"]);
    expect(r.order).toEqual(["B", "C", "A"]);
    expect(r.mostCorrelated).toMatchObject({ a: "B", b: "C" });
  });

  it("gives a hedge a negative share of the risk", () => {
    const history = { A: closes(f1), H: closes(f1.map((x, i) => -x * 0.5 + 0.001 * Math.sin(i))) };
    const r = analyzeCorrelation(["A", "H"], { A: 0.7, H: 0.3 }, history);
    const h = r.risks.find((p) => p.ticker === "H")!;
    expect(h.risk).toBeLessThan(0);
    expect(r.bestHedge!.corr).toBeLessThan(-0.9);
  });

  it("weighs only positions with history and money, but still shows the rest", () => {
    const history = { A: closes(f1), B: closes(f2), NEW: closes([0.01]) };
    const r = analyzeCorrelation(["A", "B", "NEW"], { A: 0.45, B: 0.45, NEW: 0.1 }, history);
    expect(r.analysed).toEqual(["A", "B"]);
    expect(r.order).toContain("NEW");
    expect(r.corr.A.NEW).toBeNaN();
    expect(r.risks.reduce((s, p) => s + p.weight, 0)).toBeCloseTo(1);
  });

  it("weights the average correlation by money", () => {
    const twin = f1.map((x, i) => x + 0.002 * Math.sin(i));
    const history = { A: closes(f1), B: closes(twin), C: closes(f2) };
    const heavyTwins = analyzeCorrelation(["A", "B", "C"], { A: 0.49, B: 0.49, C: 0.02 }, history);
    const lightTwins = analyzeCorrelation(["A", "B", "C"], { A: 0.02, B: 0.02, C: 0.96 }, history);
    expect(heavyTwins.weightedCorrelation!).toBeGreaterThan(lightTwins.weightedCorrelation!);
  });
});
