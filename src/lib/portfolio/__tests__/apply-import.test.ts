import { describe, expect, it } from "vitest";
import type { Portfolio } from "@/types/portfolio";
import { applyImport, removedByReplace } from "../apply-import";

const NOW = "2026-12-23T10:00:00.000Z";
const portfolio: Portfolio = {
  id: "p",
  name: "Mine",
  positions: [
    { ticker: "AAPL", shares: 10, avg_cost: 100, added_at: "2024-01-01T00:00:00.000Z", notes: "keep me" },
    { ticker: "KO", shares: 5, avg_cost: 60, added_at: "2023-01-01T00:00:00.000Z", notes: "dividends" },
  ],
  transaction_history: [
    { id: "t", ticker: "KO", side: "sell", shares: 1, price: 70, executed_at: "2024-02-01T00:00:00.000Z", realized_gain_loss: 10 },
  ],
  created_at: "2023-01-01T00:00:00.000Z",
  realized_gain_loss: 10,
  cash: 500,
  show_cash: true,
};
const imported = [
  { ticker: "AAPL", shares: 30, avg_cost: 200 },
  { ticker: "MSFT", shares: 2, avg_cost: 400 },
];

describe("adding", () => {
  const { positions } = applyImport(portfolio, imported, "add", NOW);

  it("sums the shares at the weighted average price, keeping notes and date", () => {
    expect(positions[0]).toEqual({ ...portfolio.positions[0], shares: 40, avg_cost: 175 });
  });
  it("leaves alone what the import does not mention", () => {
    expect(positions[1]).toBe(portfolio.positions[1]);
  });
  it("puts new companies in, dated today", () => {
    expect(positions[2]).toEqual({ ticker: "MSFT", shares: 2, avg_cost: 400, added_at: NOW, notes: "" });
  });
});

describe("replacing", () => {
  it("leaves only what was imported, with the notes and date of what was held", () => {
    expect(applyImport(portfolio, imported, "replace", NOW).positions).toEqual([
      { ...portfolio.positions[0], shares: 30, avg_cost: 200 },
      { ticker: "MSFT", shares: 2, avg_cost: 400, added_at: NOW, notes: "" },
    ]);
  });
  it("names what it would take out", () => {
    expect(removedByReplace(["AAPL", "KO"], ["AAPL", "MSFT"])).toEqual(["KO"]);
  });
});

describe.each(["add", "replace"] as const)("in both modes (%s)", (mode) => {
  it("does not touch the history, the realised gain, the cash or the original", () => {
    const before = structuredClone(portfolio);
    const after = applyImport(portfolio, imported, mode, NOW);
    expect({ ...after, positions: [] }).toEqual({ ...before, positions: [] });
    expect(portfolio).toEqual(before);
  });
  it("adds up a company that comes twice (BRK.B and BRK-B)", () => {
    const twice = [1, 3].map((shares) => ({ ticker: "BRK-B", shares, avg_cost: shares * 100 }));
    expect(applyImport(portfolio, twice, mode, NOW).positions.at(-1)).toMatchObject({ ticker: "BRK-B", shares: 4, avg_cost: 250 });
  });
  it("changes nothing when there is nothing to import", () => {
    expect(applyImport(portfolio, [], mode, NOW)).toBe(portfolio);
  });
});
