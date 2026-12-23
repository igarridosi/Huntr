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

describe("what was paid, in its own currency", () => {
  const euros = { original_cost: 100, original_currency: "EUR" };
  const [apple, ...rest] = portfolio.positions;
  const holding = { ...portfolio, positions: [{ ...apple, ...euros }, ...rest] };
  const paste = (extra: object) => [{ ticker: "AAPL", shares: 30, avg_cost: 200, ...extra }];

  it("is kept for a new company", () => {
    expect(applyImport({ ...portfolio, positions: [] }, paste(euros), "add", NOW).positions[0]).toMatchObject(euros);
  });
  it("is averaged when the currencies are the same", () => {
    const [position] = applyImport(holding, paste({ original_cost: 180, original_currency: "EUR" }), "add", NOW).positions;
    expect(position).toMatchObject({ shares: 40, avg_cost: 175, original_cost: 160, original_currency: "EUR" });
  });
  it.each([
    ["another currency", holding, { original_cost: 180, original_currency: "USD" }],
    ["an older position without it", portfolio, euros],
    ["a paste without it", holding, {}],
  ])("is not made up when adding to %s", (_, before, extra) => {
    expect(applyImport(before, paste(extra), "add", NOW).positions[0]).toEqual({ ...apple, shares: 40, avg_cost: 175 });
  });
  it("is the new one, or none, when replacing", () => {
    const dollars = { original_cost: 180, original_currency: "USD" };
    expect(applyImport(holding, paste(dollars), "replace", NOW).positions[0]).toMatchObject(dollars);
    expect(applyImport(holding, paste({}), "replace", NOW).positions[0]).not.toHaveProperty("original_cost");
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
