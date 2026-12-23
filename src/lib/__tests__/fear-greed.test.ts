import { describe, expect, it } from "vitest";
import { computeFearGreed, describeReading, extremesOf, percentileAt, pointsIn, readingsOn, zoneOf, type FearGreedSymbol } from "../fear-greed";

/** `days` trading days from 2025-01-01, weekends skipped. */
function tradingDays(days: number, start = "2025-01-01"): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  while (out.length < days) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

const series = (dates: string[], f: (i: number) => number) => dates.map((date, i) => ({ date, close: f(i) }));

/**
 * A market that drifts sideways for `calm` days, then turns: a `turn` of +1
 * rallies (stocks, junk bonds and the average stock up, bonds and the VIX
 * down), -1 sells off (all of it the other way).
 */
function market(dates: string[], calm: number, turn: 1 | -1) {
  const after = (i: number) => Math.max(0, i - calm);
  const wiggle = (i: number, p: number) => Math.sin(i / p);
  const history: Partial<Record<FearGreedSymbol, Array<{ date: string; close: number }>>> = {
    "^GSPC": series(dates, (i) => 4000 + wiggle(i, 5) * 30 + turn * after(i) * 25),
    "^VIX": series(dates, (i) => Math.max(9, 18 + wiggle(i, 6) - turn * after(i) * 0.6)),
    HYG: series(dates, (i) => 80 + wiggle(i, 9) * 0.3 + turn * after(i) * 0.08),
    IEF: series(dates, (i) => 95 + wiggle(i, 11) * 0.3),
    SPY: series(dates, (i) => 400 + wiggle(i, 5) * 3 + turn * after(i) * 2.5),
    TLT: series(dates, (i) => 90 + wiggle(i, 13) * 0.5 - turn * after(i) * 0.15),
    RSP: series(dates, (i) => 170 + wiggle(i, 7) + turn * after(i) * 1.6),
  };
  return history;
}

describe("percentileAt", () => {
  it("places the latest value among the past year", () => {
    const values = Array.from({ length: 300 }, (_, i) => i);
    expect(percentileAt(values, 299)).toBe(100);
    const flat = Array.from({ length: 300 }, () => 5);
    expect(percentileAt(flat, 299)).toBe(50);
    expect(percentileAt([...values.slice(0, 299), -1], 299)).toBe(0);
  });

  it("needs half a year to compare against", () => {
    expect(percentileAt(Array.from({ length: 100 }, (_, i) => i), 99)).toBeNull();
  });
});

describe("computeFearGreed", () => {
  const dates = tradingDays(520);

  it("reads a broad rally as greed", () => {
    const last = computeFearGreed(market(dates, 490, 1)).at(-1)!;
    expect(last.value).toBeGreaterThan(80);
    expect(last.components.momentum).toBeGreaterThan(90);
    expect(last.components.volatility).toBeGreaterThan(90);
  });

  it("reads a broad sell-off as fear", () => {
    const last = computeFearGreed(market(dates, 490, -1)).at(-1)!;
    expect(last.value).toBeLessThan(20);
    expect(last.components.momentum).toBeLessThan(10);
    expect(last.components.safeHaven).toBeLessThan(10);
  });

  it("starts only once a year of history can score three signals, and stays within 0 to 100", () => {
    const points = computeFearGreed(market(dates, dates.length, 1));
    expect(points.length).toBeGreaterThan(0);
    expect(points[0].date > dates[100]).toBe(true);
    expect(points.every((p) => p.value >= 0 && p.value <= 100)).toBe(true);
  });

  it("carries a symbol's last close over a day it did not trade", () => {
    const history = market(dates, 400, 1);
    history.HYG = history.HYG!.filter((_, i) => i % 7 !== 3);
    const last = computeFearGreed(history).at(-1)!;
    expect(last.components.junk).toBeDefined();
  });

  it("is empty without the S&P 500", () => {
    expect(computeFearGreed({ "^VIX": series(dates, () => 20) })).toEqual([]);
  });
});

describe("ranges and zones", () => {
  const points = tradingDays(300, "2025-06-02").map((date, i) => ({ date, value: (i * 7) % 100, components: {} }));

  it("cuts the week, the month and the year so far", () => {
    expect(pointsIn(points, "1W")).toHaveLength(6);
    expect(pointsIn(points, "1M")).toHaveLength(22);
    const ytd = pointsIn(points, "YTD");
    expect(ytd.every((p) => p.date.startsWith("2026"))).toBe(true);
    expect(ytd[0].date).toBe("2026-01-01");
  });

  it("names the extremes and the zones", () => {
    const ext = extremesOf([
      { date: "a", value: 40, components: {} },
      { date: "b", value: 12, components: {} },
      { date: "c", value: 81, components: {} },
    ])!;
    expect([ext.low.date, ext.high.date]).toEqual(["b", "c"]);
    expect(zoneOf(12).label).toBe("Extreme fear");
    expect(zoneOf(50).label).toBe("Neutral");
    expect(zoneOf(100).label).toBe("Extreme greed");
  });
});

describe("readingsOn", () => {
  it("reads each signal's inputs on the last day, the same ones it was scored on", () => {
    const dates = tradingDays(400);
    const history = market(dates, 380, -1);
    const r = readingsOn(history);
    const vix = history["^VIX"]!;
    const last = vix.at(-1)!.close;
    const avg = vix.slice(-50).reduce((a, p) => a + p.close, 0) / 50;
    expect(r.volatility).toEqual({ kind: "level", value: last, average: expect.closeTo(avg, 6) });
    const ret = (s: Array<{ close: number }>) => s.at(-1)!.close / s.at(-21)!.close - 1;
    expect(r.junk).toEqual({ kind: "race", lead: expect.closeTo(ret(history.HYG!), 9), lag: expect.closeTo(ret(history.IEF!), 9) });
    expect(Object.keys(r).sort()).toEqual(["breadth", "junk", "momentum", "safeHaven", "volatility"]);
  });

  it("reads a given day, and nothing for a day the S&P 500 did not trade", () => {
    const dates = tradingDays(400);
    const history = market(dates, 380, 1);
    expect(readingsOn(history, dates[300]).volatility).toMatchObject({ value: history["^VIX"]![300].close });
    expect(readingsOn(history, "2020-01-01")).toEqual({});
  });
});

describe("describeReading", () => {
  it("says where the VIX sits against its average, then what that scored", () => {
    expect(describeReading("volatility", { kind: "level", value: 31.42, average: 21.2 }, 1)).toBe(
      "VIX at 31.4, 48% above its 50-day average. 1 of 100: about its most fearful reading of the year."
    );
  });

  it("says how far the S&P 500 is from its average, with small gaps to a tenth", () => {
    expect(describeReading("momentum", { kind: "level", value: 6812.3, average: 6980 }, 30)).toBe(
      "S&P 500 at 6,812, 2.4% below its 125-day average. 30 of 100: fear."
    );
  });

  it("names both sides of a race and who leads it", () => {
    expect(describeReading("junk", { kind: "race", lead: -0.012, lag: 0.008 }, 0)).toBe(
      "Over 20 days, high-yield bonds −1.2% and Treasuries +0.8%: junk trails by 2.0 points. 0 of 100: about its most fearful reading of the year."
    );
    expect(describeReading("breadth", { kind: "race", lead: -0.01, lag: -0.041 }, 99)).toBe(
      "Over 20 days, the average stock −1.0% and the S&P 500 −4.1%: the average stock leads by 3.1 points. 99 of 100: about its greediest reading of the year."
    );
  });

  it("agrees the verb with a plural side", () => {
    expect(describeReading("safeHaven", { kind: "race", lead: -0.056, lag: 0.051 }, 0)).toContain("stocks trail by 10.7 points");
  });

  it("leaves the score out when the signal has none today", () => {
    expect(describeReading("safeHaven", { kind: "race", lead: 0.02, lag: 0.02 }, undefined)).toBe(
      "Over 20 days, stocks +2.0% and long bonds +2.0%: even."
    );
  });
});
