import { describe, expect, it } from "vitest";
import type { PortfolioTransaction } from "@/types/portfolio";
import type { Closes } from "../correlation";
import * as evolution from "../evolution";
import { unexplainedShares, type Evolution } from "../evolution";
import { converter, type PriceHistory } from "../prices";

type History = Record<string, Closes>;
const dollars = (history: History): PriceHistory =>
  Object.fromEntries(Object.entries(history).map(([t, rows]) => [t, { currency: "USD", closes: rows }]));
/** Everything in dollars, unless a test says otherwise. */
const input = (history: History, spy: Closes | undefined, from: string | null = null) => {
  const prices = dollars(spy ? { ...history, SPY: spy } : history);
  return { prices, benchmark: "SPY", convert: converter("USD", prices), from };
};
type Held = Parameters<typeof evolution.currentHoldings>[0];
const currentHoldings = (positions: Held, history: History, spy: Closes | undefined, from?: string) =>
  evolution.currentHoldings(positions, input(history, spy, from));
const myReturn = (transactions: PortfolioTransaction[], history: History, spy: Closes | undefined, from?: string) =>
  evolution.myReturn(transactions, [], input(history, spy, from));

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

  it.each<[string, Array<{ ticker: string; shares: number }>, History]>([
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
    expect(myReturn([], { A: closes(10, 11, 12) }, SPY).points).toEqual([]);
    expect(unexplainedShares([today], [])).toEqual(["A"]);
  });
});

describe("the return of the operations", () => {
  const history = { A: closes(10, 11, 12, 12), B: closes(20, 20, 22, 11) };

  it("counts purchases as capital of their day, and neither them nor sales as a return", () => {
    // Day 2: 10 A at 10 = 100. Day 3: 110, +10%.
    // Day 4: buys 5 B at 22: (120 + 110) / (110 + 110).
    // Day 5: sells A at 12: (55 + 120) / 230.
    const operations = [tx("buy", "A", 2, 10, 10), tx("buy", "B", 4, 5, 22), tx("sell", "A", 5, 10, 12)];
    const out = myReturn(operations, history, closes(100, 101, 102, 103));
    const day4 = 1.1 * (230 / 220);
    expect(line(out)).toEqual([0, 10, day4 * 100 - 100, (day4 * 175) / 230 * 100 - 100].map((n) => Number(n.toFixed(6))));
    expect(spy(out)).toEqual([0, 1, 2, 3]);
    // 120 + 55 out or left, 210 in.
    expect(out.gain).toBeCloseTo(-35);
  });

  it("starts, benchmark included, on the first purchase", () => {
    const out = myReturn([tx("buy", "A", 3, 1, 11)], history, SPY);
    expect(out.points[0].isoDate).toBe(day(3));
    expect(spy(out)[0]).toBe(0);
  });

  it("measures a range from the last close before it", () => {
    // The 3rd is the last close up to the start: 11 → 12.
    const out = myReturn([tx("buy", "A", 2, 1, 10)], { A: closes(10, 11, null, null, 12) }, undefined, day(4));
    expect(out.points.map((p) => p.isoDate)).toEqual([day(3), day(6)]);
    expect(line(out)[1]).toBeCloseTo((12 / 11 - 1) * 100, 5);
    expect(out.gain).toBeCloseTo(1);
  });

  it("uses what was really paid, fees included", () => {
    const paid = { ...tx("buy", "A", 2, 10, 10), total: 101, total_currency: "USD" };
    expect(myReturn([paid], history, SPY).gain).toBeCloseTo(120 - 101);
  });

  it("puts opening shares in at the market price of their day", () => {
    const out = evolution.myReturn([tx("sell", "A", 4, 4, 12)], [{ ticker: "A", shares: 10, date: day(2) }], input(history, SPY));
    expect(line(out)).toEqual([0, 10, 20, 20]);
    expect(out.gain).toBeCloseTo(20);
  });

  it("values a company without prices at what was paid for it, never at 0, and says so", () => {
    const long = { A: Array.from({ length: 20 }, (_, i) => ({ date: day(i + 2), close: 10 })) };
    const out = myReturn([tx("buy", "A", 2, 1, 10), tx("buy", "GONE", 2, 1, 1000)], long, undefined);
    expect(line(out).every((pct) => pct === 0)).toBe(true);
    expect(out).toMatchObject({ gain: 0, stale: ["GONE"], missing: [] });
  });

  it.each([
    ["given and gone for nothing", [tx("buy", "WARRANT", 3, 2, 0), tx("sell", "WARRANT", 4, 2, 0)], []],
    ["given and still held", [tx("buy", "WARRANT", 3, 2, 0)], ["WARRANT"]],
    ["given, and only partly gone", [tx("buy", "WARRANT", 3, 2, 0), tx("sell", "WARRANT", 4, 1, 0)], ["WARRANT"]],
  ])("sets aside free shares without a price: %s", (_, warrants, missing) => {
    const out = myReturn([tx("buy", "A", 2, 1, 10), ...warrants], history, SPY);
    expect(out.missing).toEqual(missing);
    expect(line(out)).toEqual([0, 10, 20, 20]);
  });
});

describe("days without a price", () => {
  /** A closes every day of March from the 2nd; B only on the days given. */
  const every = Array.from({ length: 29 }, (_, i) => ({ date: day(i + 2), close: 10 }));
  const only = (...days: number[]) => days.map((n) => ({ date: day(n), close: 20 }));
  const span = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const run = (operations: PortfolioTransaction[], b: Closes, from?: string) =>
    myReturn([tx("buy", "A", 2, 1, 10), ...operations], { A: every, B: b }, undefined, from);
  const bought = tx("buy", "B", 3, 2, 18);

  it("says when the prices begin, and that the purchase price stands in until then", () => {
    const out = run([bought], only(...span(16, 30)));
    expect(out.lateStart).toEqual([{ ticker: "B", firstClose: day(16), atPurchasePrice: true }]);
    expect(out.stale).toEqual([]);
    // 10 + 36 until the 16th, then 10 + 40.
    expect(out.points[13].portfolioPct).toBeCloseTo(0);
    expect(out.gain).toBeCloseTo(4);
  });

  it("tells a later gap apart from a late start", () => {
    const out = run([bought], only(3, 4, 5, ...span(20, 30)));
    expect(out).toMatchObject({ stale: ["B"], lateStart: [] });
  });

  it("reports both when a company has both", () => {
    const out = run([bought], only(14, 15, 28, 29));
    expect(out.stale).toEqual(["B"]);
    expect(out.lateStart).toMatchObject([{ ticker: "B", firstClose: day(14) }]);
  });

  it("does not call a sale's price, or a later one, the purchase price", () => {
    const sold = run([bought, tx("sell", "B", 6, 1, 25)], only(...span(16, 30)));
    expect(sold.lateStart).toMatchObject([{ ticker: "B", atPurchasePrice: false }]);
    const opening = evolution.myReturn(
      [tx("buy", "A", 2, 1, 10)],
      [{ ticker: "B", shares: 2, date: day(2) }],
      input({ A: every, B: only(...span(16, 30)) }, undefined)
    );
    expect(opening.lateStart).toMatchObject([{ ticker: "B", atPurchasePrice: false }]);
  });

  it("keeps quiet when the range chosen begins after them", () => {
    const late = only(...span(12, 30));
    expect(run([bought], late).lateStart).toHaveLength(1);
    expect(run([bought], late, day(20))).toMatchObject({ lateStart: [], stale: [] });
    expect(run([bought], only(3, 4, ...span(16, 30)), day(20))).toMatchObject({ lateStart: [], stale: [] });
  });

  it("keeps quiet about a few days, as with any other price", () => {
    expect(run([bought], only(...span(8, 30)))).toMatchObject({ lateStart: [], stale: [] });
  });
});

describe("another currency", () => {
  const prices: PriceHistory = {
    A: { currency: "USD", closes: closes(100, 100, 110) },
    L: { currency: "GBp", closes: closes(1000, 1000, 1000) },
    SPY: { currency: "USD", closes: SPY },
    // The euro goes from 1.00 to 1.25 dollars; no rate on the 4th.
    "EURUSD=X": { currency: "USD", closes: closes(1, 1.25, null) },
    "GBPUSD=X": { currency: "USD", closes: closes(2, 2, 2) },
  };
  const euros = { prices, benchmark: "SPY", convert: converter("EUR", prices), from: null };

  it("converts each day at its own rate, the benchmark too, and carries the last one", () => {
    const out = evolution.myReturn([{ ...tx("buy", "A", 2, 1, 100), total: 100, total_currency: "EUR" }], [], euros);
    // 100 €, then 100 / 1.25 = 80 €, then 110 / 1.25 = 88 €.
    expect(line(out)).toEqual([0, -20, -12]);
    expect(out.gain).toBeCloseTo(-12);
    expect(spy(out)).toEqual([0, -12, Number((121 / 1.25 - 100).toFixed(6))]);
  });

  it("reads pence as pounds", () => {
    // 10 shares at 1000p = £100 = $200 = 200 €, then 160 €.
    const out = evolution.myReturn([{ ...tx("buy", "L", 2, 10, 10), price_currency: "GBP" }], [], euros);
    expect(line(out)).toEqual([0, -20, -20]);
    expect(out.gain).toBeCloseTo(-40);
  });

  it("weighs today's holdings in one currency", () => {
    const out = evolution.currentHoldings([{ ticker: "A", shares: 2 }, { ticker: "L", shares: 10 }], euros);
    // 200 + 200, then 160 + 160, then 176 + 160.
    expect(line(out)).toEqual([0, -20, -16]);
  });

  it("never takes a missing rate for a total loss", () => {
    const rest = { ...prices };
    delete rest["EURUSD=X"];
    const paid = { ...tx("buy", "A", 2, 1, 100), total: 100, total_currency: "EUR" };
    const out = evolution.myReturn([paid], [], { ...euros, prices: rest, convert: converter("EUR", rest) });
    expect(out).toMatchObject({ points: [], gain: null, noRate: ["USD"] });
  });

  it("names the currency when there is no rate at all", () => {
    const rest = { ...prices };
    delete rest["GBPUSD=X"];
    const out = evolution.myReturn([tx("buy", "A", 2, 1, 100), { ...tx("buy", "L", 2, 10, 10), price_currency: "GBP" }], [], {
      ...euros,
      prices: rest,
      convert: converter("EUR", rest),
    });
    expect(out.noRate).toContain("GBp");
    expect(line(out)).toEqual([0, -20, -12]);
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
