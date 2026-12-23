import { describe, expect, it } from "vitest";
import type { PortfolioTransaction } from "@/types/portfolio";
import { currentHoldings, myReturn, unexplainedShares, type DailyHistory, type Evolution } from "../evolution";

const day = (n: number) => `2026-03-${String(n).padStart(2, "0")}`;
/** Closes from March 2nd on; null is a day without trading. */
const closes = (...values: Array<number | null>) =>
  values.flatMap((close, i) => (close === null ? [] : [{ date: day(i + 2), close }]));
const tx = (side: "buy" | "sell", ticker: string, n: number, shares: number, price: number): PortfolioTransaction => ({
  id: `${side}${ticker}${n}`,
  ticker,
  side,
  shares,
  price,
  executed_at: `${day(n)}T10:00:00.000Z`,
  realized_gain_loss: 0,
});
const line = (e: Evolution) => e.points.map((p) => Number(p.portfolioPct.toFixed(6)));
const spy = (e: Evolution) => e.points.map((p) => p.benchmarkPct && Number(p.benchmarkPct.toFixed(6)));
const SPY = closes(100, 110, 121);

describe("today's holdings", () => {
  it("matches the sums done by hand for two companies", () => {
    // 10×10 + 5×20 = 200, then 10×11 + 5×22 = 220, then 10×12 + 5×18 = 210.
    const out = currentHoldings([{ ticker: "A", shares: 10 }, { ticker: "B", shares: 5 }], { A: closes(10, 11, 12), B: closes(20, 22, 18) }, SPY);
    expect(line(out)).toEqual([0, 10, 5]);
    expect(spy(out)).toEqual([0, 10, 21]);
    expect(out.missing).toEqual([]);
  });

  it("brings in a company that went public halfway without a jump", () => {
    // Day 3: only A, +10%. Day 4: A and B, 110+1000 → 110+1110.
    const out = currentHoldings([{ ticker: "A", shares: 1 }, { ticker: "B", shares: 10 }], { A: closes(100, 110, 110), B: closes(null, 100, 111) }, SPY);
    expect(line(out)).toEqual([0, 10, Number(((1.1 * 1220) / 1110 * 100 - 100).toFixed(6))]);
  });

  it("carries the last price over days without trading", () => {
    const out = currentHoldings([{ ticker: "A", shares: 1 }, { ticker: "B", shares: 1 }], { A: closes(100, null, 120), B: closes(100, 110, 110) }, SPY);
    expect(line(out)).toEqual([0, 5, 15]);
  });

  it("names the companies without a history and draws the rest", () => {
    const out = currentHoldings([{ ticker: "A", shares: 1 }, { ticker: "B", shares: 9 }, { ticker: "C", shares: 9 }], { A: closes(10, 11), B: [], C: closes(5) }, SPY);
    expect(out.missing).toEqual(["B", "C"]);
    expect(line(out)).toEqual([0, 10, 10]);
  });

  it("starts the benchmark the day the holdings do", () => {
    const out = currentHoldings([{ ticker: "A", shares: 1 }], { A: closes(null, 10, 11) }, SPY);
    expect(out.points[0].isoDate).toBe(day(3));
    expect(spy(out)).toEqual([0, 10]);
  });

  it("holds the benchmark at 0, not at -100%, until it trades", () => {
    expect(spy(currentHoldings([{ ticker: "A", shares: 1 }], { A: closes(10, 11, 12) }, closes(null, 100, 105)))).toEqual([0, 0, 5]);
  });

  it("has no benchmark figure without benchmark prices", () => {
    expect(spy(currentHoldings([{ ticker: "A", shares: 1 }], { A: closes(10, 11) }, undefined))).toEqual([null, null]);
  });

  it.each<[string, Array<{ ticker: string; shares: number }>, DailyHistory]>([
    ["no positions", [], {}],
    ["no history", [{ ticker: "A", shares: 1 }], {}],
    ["one day of prices", [{ ticker: "A", shares: 1 }], { A: closes(10) }],
  ])("draws nothing with %s", (_what, positions, history) => {
    expect(currentHoldings(positions, history, SPY).points).toEqual([]);
  });
});

describe("a portfolio pasted today", () => {
  const today = { ticker: "A", shares: 3, avg_cost: 50, notes: "", added_at: new Date().toISOString() };

  it.each([["1W", 6], ["1M", 24], ["YTD", 200], ["1Y", 252]])("has a line over %s", (_range, days) => {
    const start = Date.now() - days * 86_400_000;
    const rows = Array.from({ length: days }, (_, i) => ({ date: new Date(start + i * 86_400_000).toISOString().slice(0, 10), close: 100 + i }));
    const { points } = currentHoldings([today], { A: rows }, rows);
    expect(points).toHaveLength(days);
    expect(points[days - 1].portfolioPct).toBeCloseTo(days - 1);
    expect(points[days - 1].benchmarkPct).toBeCloseTo(days - 1);
  });

  it("has no return of its own to show", () => {
    expect(myReturn([today], [], { A: closes(10, 11, 12) }, SPY, false).points).toEqual([]);
    expect(unexplainedShares([today], [])).toEqual(["A"]);
  });
});

describe("the return of the operations", () => {
  const history = { A: closes(10, 11, 12, 12), B: closes(20, 20, 22, 11) };

  it("does not count money going in or out as a return", () => {
    // Day 2: 10 A at 10 = 100. Day 3: 110, +10%.
    // Day 4: buys 5 B at 22; 120 + 110, 110 of it new: 120/110.
    // Day 5: sells A at 12; 55 left and 120 out, from 230: 175/230.
    const operations = [tx("buy", "A", 2, 10, 10), tx("buy", "B", 4, 5, 22), tx("sell", "A", 5, 10, 12)];
    const out = myReturn([], operations, history, closes(100, 101, 102, 103), false);
    expect(line(out)).toEqual([0, 10, 20, Number(((1.2 * 175) / 230 * 100 - 100).toFixed(6))]);
    expect(spy(out)).toEqual([0, 1, 2, 3]);
  });

  it("starts, benchmark included, on the first purchase", () => {
    const out = myReturn([], [tx("buy", "A", 3, 1, 11)], history, SPY, true);
    expect(out.points[0].isoDate).toBe(day(3));
    expect(spy(out)[0]).toBe(0);
  });

  it("leaves out, and names, an operation without prices", () => {
    const out = myReturn([], [tx("buy", "A", 2, 1, 10), tx("buy", "GONE", 2, 1, 1000)], history, SPY, false);
    expect(out.missing).toEqual(["GONE"]);
    expect(line(out)).toEqual([0, 10, 20, 20]);
  });
});

describe("shares the operations do not explain", () => {
  it("finds none when they add up, whatever the rounding", () => {
    expect(unexplainedShares([{ ticker: "a", shares: 0.1 + 0.2 }], [tx("buy", "A", 2, 0.1, 1), tx("buy", "A", 3, 0.2, 1)])).toEqual([]);
    expect(unexplainedShares([], [tx("buy", "A", 2, 1, 1), tx("sell", "A", 3, 1, 1)])).toEqual([]);
  });
  it("names what was pasted, edited or removed", () => {
    const held = [{ ticker: "PASTED", shares: 1 }, { ticker: "EDITED", shares: 5 }];
    expect(unexplainedShares(held, [tx("buy", "EDITED", 2, 4, 1), tx("buy", "REMOVED", 2, 1, 1)])).toEqual(["PASTED", "EDITED", "REMOVED"]);
  });
});
