import { describe, expect, it } from "vitest";
import type { FundamentalsTimeSeriesRow, TimeSeriesFinancialsCache } from "@/types/yahoo";
import { mapTimeSeriesFinancials } from "../mappers";
import { buybackFraction, countIsWholeCompany, estimateEps, fillFromFilings, mergeWithCached, perShareFacts } from "../statement-gaps";

// Every company and figure here is invented.

type Row = FundamentalsTimeSeriesRow;
const DAY = 86_400_000;

/** A row as Yahoo sends it today: no total revenue, EBITDA, EPS or average shares. */
const row = (date: string, over: Record<string, unknown> = {}): Row => ({
  date,
  operatingRevenue: 1000,
  grossProfit: 600,
  costOfRevenue: 400,
  EBIT: 250,
  reconciledDepreciation: 50,
  netIncome: 200,
  netIncomeCommonStockholders: 200,
  ordinarySharesNumber: 100,
  totalAssets: 5000,
  operatingCashFlow: 300,
  ...over,
});
const complete = (date: string, over: Record<string, unknown> = {}) =>
  row(date, { totalRevenue: 1000, EBITDA: 300, dilutedEPS: 1.9, basicEPS: 1.95, dilutedAverageShares: 105, basicAverageShares: 102, ...over });

const cacheOf = (annual: Row[], quarterly: Row[] = []): TimeSeriesFinancialsCache => ({
  income: { annual, quarterly },
  balance: { annual, quarterly },
  cashflow: { annual, quarterly },
});
const incomeOf = (r: Row) => mapTimeSeriesFinancials("ACME", cacheOf([r])).income_statement.annual[0];

const fact = (start: string, end: string, val: number, accn: string, filed: string, form = "10-K") => ({ start, end, val, accn, filed, form });
type Fact = ReturnType<typeof fact>;
/** Diluted and basic alike, which is enough for what is tested. */
const factsOf = (eps: Record<string, Fact[]>, shares: Fact[]) =>
  perShareFacts({
    "us-gaap": {
      EarningsPerShareDiluted: { units: eps },
      EarningsPerShareBasic: { units: eps },
      WeightedAverageNumberOfDilutedSharesOutstanding: { units: { shares } },
      WeightedAverageNumberOfSharesOutstandingBasic: { units: { shares } },
    },
  });

describe("mapping a row Yahoo sent incomplete", () => {
  it("works out revenue and EBITDA, and says so", () => {
    const is = incomeOf(row("2025-12-31", { operatingRevenue: 900 }));
    expect(is.revenue).toBe(1000);
    expect(is.ebitda).toBe(300);
    expect(is.sources).toEqual({ revenue: "computed", ebitda: "computed" });
  });

  it("marks operating revenue when it stands in for the total", () => {
    const is = incomeOf(row("2025-12-31", { grossProfit: undefined, costOfRevenue: undefined }));
    expect(is.revenue).toBe(1000);
    expect(is.sources?.revenue).toBe("operating");
  });

  it("leaves a missing figure missing, and a real zero a zero", () => {
    const missing = incomeOf(row("2025-12-31", { EBIT: undefined }));
    expect([missing.eps_diluted, missing.eps_basic, missing.shares_outstanding_diluted, missing.ebitda]).toEqual([null, null, null, null]);
    expect(incomeOf(complete("2025-12-31", { dilutedEPS: 0 })).eps_diluted).toBe(0);
  });

  it("takes reported figures as they come, unmarked", () => {
    const is = incomeOf(complete("2025-12-31", { EBITDA: 310 }));
    expect(is.ebitda).toBe(310);
    expect(is.sources).toBeUndefined();
  });
});

describe("a new answer over the cached one", () => {
  it("keeps what only the old one has", () => {
    const { annual } = mergeWithCached({ annual: [row("2025-12-31")], quarterly: [] }, cacheOf([complete("2025-12-31T00:00:00.000Z")]));
    expect(annual[0]).toMatchObject({ dilutedEPS: 1.9, dilutedAverageShares: 105, EBITDA: 300, totalRevenue: 1000 });
  });

  it("prefers the new figure where both have one", () => {
    const { annual } = mergeWithCached({ annual: [complete("2025-12-31", { dilutedEPS: 1.91 })], quarterly: [] }, cacheOf([complete("2025-12-31")]));
    expect(annual[0].dilutedEPS).toBe(1.91);
  });

  it("does not carry an EPS across a split or a restatement", () => {
    const old = cacheOf([complete("2025-12-31")]);
    const afterSplit = mergeWithCached({ annual: [row("2025-12-31", { ordinarySharesNumber: 1000 })], quarterly: [] }, old);
    const restated = mergeWithCached({ annual: [row("2025-12-31", { netIncome: 150 })], quarterly: [] }, old);
    expect(afterSplit.annual[0].dilutedEPS).toBeUndefined();
    expect(restated.annual[0].dilutedEPS).toBeUndefined();
  });

  it("works an estimate out again instead of keeping it, and keeps a filed figure's label", () => {
    const old = cacheOf([row("2025-12-31", { dilutedEPS: 2, basicEPS: 1.95, filled: { dilutedEPS: "estimate", basicEPS: "filing" } })]);
    const { annual } = mergeWithCached({ annual: [row("2025-12-31")], quarterly: [] }, old);
    expect(annual[0].dilutedEPS).toBeUndefined();
    expect(annual[0]).toMatchObject({ basicEPS: 1.95, filled: { basicEPS: "filing" } });
  });

  it("keeps a skipped period and the quarters of a failed read, but lets old periods roll off", () => {
    const old = cacheOf([complete("2021-12-31"), complete("2023-12-31"), complete("2024-12-31")], [complete("2025-09-30")]);
    const merged = mergeWithCached({ annual: [row("2022-12-31"), row("2023-12-31"), row("2025-12-31")], quarterly: [] }, old);
    expect(merged.annual.map((r) => r.date)).toEqual(["2022-12-31", "2023-12-31", "2024-12-31", "2025-12-31"]);
    expect(merged.quarterly).toHaveLength(1);
  });

  it("does not pass the old entry off as new when nothing came back", () => {
    expect(mergeWithCached({ annual: [], quarterly: [] }, cacheOf([complete("2025-12-31")])).annual).toEqual([]);
  });
});

describe("EPS from the filings", () => {
  const year = (val: number, accn = "a", filed = "2026-02-01") => fact("2025-01-01", "2025-12-31", val, accn, filed);

  it("fills EPS and the average count, from the latest filing", () => {
    const facts = factsOf({ "USD/shares": [year(1.8), year(1.9, "b", "2027-02-01")] }, [year(111), year(105, "b", "2027-02-01")]);
    const [out] = fillFromFilings([row("2025-12-31")], "annual", facts, []);
    expect(out).toMatchObject({ dilutedEPS: 1.9, dilutedAverageShares: 105, filled: { dilutedEPS: "filing" } });
  });

  it("matches a 52-week year that closes days before the month end", () => {
    const at = (val: number) => fact("2024-12-29", "2025-12-27", val, "a", "2026-02-01");
    expect(fillFromFilings([row("2025-12-31")], "annual", factsOf({ "USD/shares": [at(1.9)] }, [at(105)]), [])[0].dilutedEPS).toBe(1.9);
  });

  it("matches a twelve-week quarter that closes weeks before the month end", () => {
    const at = (val: number) => fact("2026-02-16", "2026-05-10", val, "q", "2026-06-01", "10-Q");
    const [out] = fillFromFilings([row("2026-05-31")], "quarterly", factsOf({ "USD/shares": [at(1.9)] }, [at(105)]), []);
    expect(out.filled).toMatchObject({ dilutedEPS: "filing" });
  });

  it("applies a split that came after the filing, and not one before it", () => {
    const facts = factsOf({ "USD/shares": [year(1.9)] }, [year(105)]);
    const after = fillFromFilings([row("2025-12-31", { ordinarySharesNumber: 1000 })], "annual", facts, [{ date: "2026-06-01", ratio: 10 }])[0];
    expect(after).toMatchObject({ dilutedEPS: 0.19, dilutedAverageShares: 1050 });
    const before = fillFromFilings([row("2025-12-31")], "annual", facts, [{ date: "2026-01-15", ratio: 10 }])[0];
    expect(before.dilutedEPS).toBe(1.9);
  });

  it("picks the currency the statements are in", () => {
    const facts = factsOf({ "USD/shares": [year(0.27)], "CNY/shares": [year(1.9)] }, [year(105)]);
    expect(fillFromFilings([row("2025-12-31")], "annual", facts, [])[0].dilutedEPS).toBe(1.9);
  });

  it("refuses a filed EPS that does not give the net income, or a count of another class", () => {
    expect(fillFromFilings([row("2025-12-31")], "annual", factsOf({ "USD/shares": [year(5)] }, [year(105)]), [])[0].dilutedEPS).toBeUndefined();
    expect(fillFromFilings([row("2025-12-31")], "annual", factsOf({ "USD/shares": [year(20)] }, [year(10)]), [])[0].dilutedEPS).toBeUndefined();
  });

  it("works out the fourth quarter, with a split between the two filings", () => {
    const nine = (val: number) => fact("2025-01-01", "2025-09-30", val, "q3", "2025-10-20", "10-Q");
    const facts = factsOf({ "USD/shares": [year(1.9), nine(14)] }, [year(105), nine(10.5)]);
    const quarter = row("2025-12-31", { netIncome: 52.5, netIncomeCommonStockholders: 52.5 });
    const [out] = fillFromFilings([quarter], "quarterly", facts, [{ date: "2025-11-15", ratio: 10 }]);
    expect(out.dilutedEPS).toBeCloseTo(0.5, 6);
    expect(out.dilutedAverageShares).toBe(105);
    expect(out.filled).toMatchObject({ dilutedEPS: "derived" });
  });
});

describe("the estimate", () => {
  it("is net income to common over period-end shares, marked, without average counts", () => {
    const is = incomeOf(estimateEps([row("2025-12-31", { netIncomeCommonStockholders: 190 })])[0]);
    expect(is.eps_diluted).toBe(1.9);
    expect(is.sources).toMatchObject({ eps_diluted: "estimate", eps_basic: "estimate" });
    expect(is.shares_outstanding_diluted).toBeNull();
  });

  it("does not touch a figure that is there", () => {
    expect(estimateEps([complete("2025-12-31")])[0]).toMatchObject({ dilutedEPS: 1.9, basicEPS: 1.95 });
  });

  it("needs a count that is the whole company: a receipt ratio will do, one class of two will not", () => {
    const rows = [row("2025-12-31")];
    expect(countIsWholeCompany(rows, 101)).toBe(true);
    expect(countIsWholeCompany(rows, 20)).toBe(true);
    expect(countIsWholeCompany(rows, 150_000)).toBe(false);
    expect(countIsWholeCompany(rows, null)).toBe(false);
  });
});

describe("buyback strength", () => {
  const years = (field: string, counts: number[]) => counts.map((n, i) => ({ date: new Date(Date.UTC(2022 + i, 11, 31) + DAY), [field]: n }));

  it("uses period-end shares when the average count is gone", () => {
    expect(buybackFraction(years("ordinarySharesNumber", [110, 100, 95]))).toBeCloseTo(0.05);
  });

  it("does not mix the two counts", () => {
    const rows = years("ordinarySharesNumber", [100, 100, 100]);
    rows[0].dilutedAverageShares = 110 as never;
    rows[1].dilutedAverageShares = 110 as never;
    expect(buybackFraction(rows)).toBe(0);
  });

  it("tells no data from no buybacks", () => {
    expect(buybackFraction([{ date: "2025-12-31" }])).toBeNull();
    expect(buybackFraction(years("ordinarySharesNumber", [100, 90]))).toBe(0);
    expect(buybackFraction(years("ordinarySharesNumber", [100, 100, 60]))).toBe(0);
  });
});
