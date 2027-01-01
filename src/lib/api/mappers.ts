/**
 * Yahoo Finance → Huntr domain model mappers.
 *
 * These pure functions transform the deeply-nested structures from
 * yahoo-finance2's quoteSummary (profile/quote) and fundamentalsTimeSeries
 * (financials) into our flat, typed domain interfaces.
 * No side effects, no API calls — only data transformation.
 */

import type { StockProfile, StockQuote } from "@/types/stock";
import type {
  IncomeStatement,
  BalanceSheet,
  CashFlowStatement,
  CompanyFinancials,
  FigureSource,
} from "@/types/financials";
import type {
  YahooQuoteSummaryResult,
  TimeSeriesFinancialsCache,
} from "@/types/yahoo";
import { buildTickerLogoUrl, normalizeWebsiteUrl } from "@/lib/logo";
import { sanitizeSector } from "./sector-overrides";

// ─────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────

/** Safely coerce a nullable number to 0. */
function n(value: number | null | undefined): number {
  return value ?? 0;
}

/**
 * Format a Yahoo endDate into a fiscal period label.
 *  - Annual:    "FY2024"
 *  - Quarterly: "Q3 2024"
 */
function toPeriodLabel(endDate: Date, isAnnual: boolean): string {
  const d = new Date(endDate);
  const year = d.getUTCFullYear();
  if (isAnnual) return `FY${year}`;

  // Determine calendar quarter from month
  const month = d.getUTCMonth(); // 0-11
  const quarter = Math.ceil((month + 1) / 3);
  return `Q${quarter} ${year}`;
}

/** ISO date string from Yahoo date */
function toDateString(endDate: Date): string {
  return new Date(endDate).toISOString().split("T")[0];
}

function parseMaybeDate(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (typeof value === "number") {
    return new Date(value < 1e12 ? value * 1000 : value);
  }
  if (typeof value === "string") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

// ─────────────────────────────────────────────────────────
// Profile Mapper
// ─────────────────────────────────────────────────────────

/**
 * Map Yahoo quoteSummary (price + summaryProfile) → StockProfile.
 */
export function mapToStockProfile(
  ticker: string,
  data: YahooQuoteSummaryResult
): StockProfile {
  const price = data.price;
  const profile = data.summaryProfile;
  const website = profile?.website ?? null;

  return {
    ticker: ticker.toUpperCase(),
    name: price?.longName ?? price?.shortName ?? ticker.toUpperCase(),
    sector: sanitizeSector(profile?.sector, ticker),
    industry: profile?.industry ?? "Unknown",
    ...(price?.quoteType ? { quote_type: price.quoteType } : {}),
    exchange: price?.exchangeName ?? price?.exchange ?? "Unknown",
    currency: price?.currency ?? "USD",
    country: profile?.country ?? "Unknown",
    description: profile?.longBusinessSummary ?? "",
    logo_url: buildTickerLogoUrl(website),
    website: normalizeWebsiteUrl(website),
  };
}

// ─────────────────────────────────────────────────────────
// Quote Mapper
// ─────────────────────────────────────────────────────────

/**
 * Map Yahoo quoteSummary (price + summaryDetail + defaultKeyStatistics) → StockQuote.
 */
export function mapToStockQuote(
  ticker: string,
  data: YahooQuoteSummaryResult
): StockQuote {
  const price = data.price;
  const detail = data.summaryDetail;
  const stats = data.defaultKeyStatistics;
  const financial = data.financialData;
  const earningsDates = data.calendarEvents?.earnings?.earningsDate ?? [];

  const previousClose =
    price?.regularMarketPreviousClose ??
    detail?.regularMarketPreviousClose ??
    detail?.previousClose ??
    0;

  const currentPrice = price?.regularMarketPrice ?? n(detail?.previousClose);
  const dayChange = currentPrice - previousClose;

  const rawPct =
    previousClose > 0
      ? dayChange / previousClose
      : (price?.regularMarketChangePercent ?? 0);
  const dayChangePercent = Math.abs(rawPct) > 1 ? rawPct / 100 : rawPct;

  const parsedEarnings = earningsDates
    .map((v) => parseMaybeDate(v))
    .filter((v): v is Date => v !== null)
    .sort((a, b) => a.getTime() - b.getTime());

  const sameCurrency =
    !financial?.financialCurrency || !price?.currency || financial.financialCurrency === price.currency;

  const now = Date.now();
  const dividendDate = parseMaybeDate(data.calendarEvents?.dividends?.dividendDate);
  const exDividendDate = parseMaybeDate(detail?.exDividendDate);
  const nextEarnings =
    parsedEarnings.find((date) => date.getTime() >= now) ??
    parsedEarnings[parsedEarnings.length - 1] ??
    null;

  return {
    ticker: ticker.toUpperCase(),
    price: currentPrice,
    currency: price?.currency ?? undefined,
    financial_currency: financial?.financialCurrency ?? undefined,
    current_volume:
      (price?.regularMarketVolume as number | undefined) ??
      n(detail?.volume),
    dividend_rate: n(detail?.dividendRate),
    dividend_date: dividendDate ? dividendDate.toISOString().split("T")[0] : null,
    ex_dividend_date: exDividendDate ? exDividendDate.toISOString().split("T")[0] : null,
    payout_ratio: n(detail?.payoutRatio),
    five_year_avg_dividend_yield: n(detail?.fiveYearAvgDividendYield),
    revenue_growth: n(financial?.revenueGrowth),
    earnings_growth: n(financial?.earningsGrowth),
    day_change: dayChange,
    day_change_percent: dayChangePercent,
    next_earnings_date: nextEarnings
      ? nextEarnings.toISOString().split("T")[0]
      : null,
    market_cap: price?.marketCap ?? n(detail?.marketCap),
    shares_outstanding: n(stats?.sharesOutstanding),
    pe_ratio: n(detail?.trailingPE),
    dividend_yield: n(detail?.dividendYield),
    fifty_two_week_high: n(detail?.fiftyTwoWeekHigh),
    fifty_two_week_low: n(detail?.fiftyTwoWeekLow),
    avg_volume: n(detail?.averageVolume) > 0 ? n(detail?.averageVolume) : n(detail?.averageVolume10days),
    beta: n(detail?.beta),
    // Ratios of the price to a per-share figure from the statements: only
    // meaningful when the two are in the same currency (an ADR quoted in
    // USD reporting in another currency would read wildly off). The batch
    // quote applies the same rule.
    forward_pe: sameCurrency && detail?.forwardPE && detail.forwardPE > 0 ? detail.forwardPE : null,
    price_to_book: sameCurrency && stats?.priceToBook && stats.priceToBook > 0 ? stats.priceToBook : null,
  };
}

// ─────────────────────────────────────────────────────────
// fundamentalsTimeSeries Helpers
// ─────────────────────────────────────────────────────────

/**
 * Robustly parse a date from Yahoo fundamentalsTimeSeries.
 * The date field can be a Date object, Unix timestamp (seconds), or ISO string.
 */
export function parseTimeSeriesDate(raw: unknown): Date {
  if (raw instanceof Date) return raw;
  if (typeof raw === "number") {
    // Unix timestamps from Yahoo are in seconds; JS uses milliseconds
    return raw < 1e12 ? new Date(raw * 1000) : new Date(raw);
  }
  if (typeof raw === "string") return new Date(raw);
  return new Date(0);
}

/** Safely read a numeric field from a time series row. */
function tsn(row: Record<string, unknown>, field: string): number {
  const val = row[field];
  return typeof val === "number" ? val : 0;
}

/** The same field, or null when Yahoo did not send it. */
function tsnOrNull(row: Record<string, unknown>, field: string): number | null {
  const val = row[field];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

/** Check if a row has at least one of the required sentinel fields. */
function isSubstantialRow(
  row: Record<string, unknown>,
  requiredField: string
): boolean {
  return row[requiredField] != null && typeof row[requiredField] === "number";
}

/**
 * Whether an income-statement period is worth keeping.
 *
 * Yahoo's oldest periods often carry only a peripheral line - an interest
 * expense, an EPS figure - with no top or bottom line behind them. Accepting a
 * row on the strength of any one of eight fields let those through, and since
 * `tsn` reports a missing number as 0, they arrived downstream looking like a
 * year in which the company earned nothing: a phantom zero bar at the left of
 * every chart, an axis dragged into negative territory to accommodate it, and
 * a growth base of zero that made the percentage undefined.
 *
 * A period only counts if it carries at least one headline figure. Revenue,
 * operating income, net income and EBITDA are what the charts are drawn from;
 * interest expense and EPS are not enough on their own to call it a reported
 * year.
 */
function isSubstantialIncomeRow(row: Record<string, unknown>): boolean {
  const headlineFields = [
    "totalRevenue",
    "operatingRevenue",
    "operatingIncome",
    "netIncome",
    "EBITDA",
  ];

  return headlineFields.some((field) => {
    const value = row[field];
    return typeof value === "number" && Number.isFinite(value) && value !== 0;
  });
}

// ─────────────────────────────────────────────────────────
// Income Statement — fundamentalsTimeSeries mapper
// ─────────────────────────────────────────────────────────

/**
 * Total revenue. Yahoo stopped sending it; gross profit plus cost of revenue
 * is the same figure. Operating revenue is not always: on a bank or an
 * insurer it leaves lines out, so it comes last and is marked.
 */
function revenueOf(row: Record<string, unknown>): { value: number; source?: FigureSource } {
  const total = tsn(row, "totalRevenue");
  if (total) return { value: total };
  const gross = tsnOrNull(row, "grossProfit");
  const cost = tsnOrNull(row, "costOfRevenue");
  const operating = tsn(row, "operatingRevenue");
  if (gross !== null && cost !== null && gross + cost > 0) return { value: gross + cost, source: "computed" };
  return operating ? { value: operating, source: "operating" } : { value: 0 };
}

/** EBITDA as Yahoo defines it: EBIT plus the depreciation it reconciles to. */
function ebitdaOf(row: Record<string, unknown>): { value: number | null; source?: FigureSource } {
  const reported = tsnOrNull(row, "EBITDA");
  if (reported !== null) return { value: reported };
  const ebit = tsnOrNull(row, "EBIT");
  const depreciation = tsnOrNull(row, "reconciledDepreciation");
  return ebit !== null && depreciation !== null ? { value: ebit + depreciation, source: "computed" } : { value: null };
}

function mapTsIncomeRow(
  row: Record<string, unknown>,
  isAnnual: boolean
): IncomeStatement {
  const date = parseTimeSeriesDate(row.date);
  const revenue = revenueOf(row);
  const ebitda = ebitdaOf(row);
  const filled = (row.filled ?? {}) as Record<string, FigureSource | undefined>;
  const sources = Object.fromEntries(
    Object.entries({
      revenue: revenue.source ?? filled.totalRevenue,
      ebitda: ebitda.source ?? filled.EBITDA,
      eps_basic: filled.basicEPS,
      eps_diluted: filled.dilutedEPS,
      shares_outstanding_basic: filled.basicAverageShares,
      shares_outstanding_diluted: filled.dilutedAverageShares,
    }).filter(([, source]) => source !== undefined)
  ) as IncomeStatement["sources"];
  return {
    period: toPeriodLabel(date, isAnnual),
    date: toDateString(date),
    currency: "USD",
    source: "yahoo",
    revenue: revenue.value,
    cost_of_revenue: tsn(row, "costOfRevenue"),
    gross_profit: tsn(row, "grossProfit"),
    operating_expenses: tsn(row, "operatingExpense"),
    operating_income: tsn(row, "operatingIncome"),
    interest_expense: tsn(row, "interestExpense"),
    interest_income: tsn(row, "interestIncome"),
    pre_tax_income: tsn(row, "pretaxIncome"),
    income_tax: tsn(row, "taxProvision"),
    net_income: tsn(row, "netIncome"),
    eps_basic: tsnOrNull(row, "basicEPS"),
    eps_diluted: tsnOrNull(row, "dilutedEPS"),
    shares_outstanding_basic: tsnOrNull(row, "basicAverageShares"),
    shares_outstanding_diluted: tsnOrNull(row, "dilutedAverageShares"),
    ebitda: ebitda.value,
    ...(sources && Object.keys(sources).length > 0 ? { sources } : {}),
  };
}

// ─────────────────────────────────────────────────────────
// Balance Sheet — fundamentalsTimeSeries mapper
// ─────────────────────────────────────────────────────────

function mapTsBalanceRow(
  row: Record<string, unknown>,
  isAnnual: boolean
): BalanceSheet {
  const date = parseTimeSeriesDate(row.date);
  const cash = tsn(row, "cashAndCashEquivalents");
  const cashAndStInv = tsn(row, "cashCashEquivalentsAndShortTermInvestments");

  return {
    period: toPeriodLabel(date, isAnnual),
    date: toDateString(date),
    currency: "USD",
    source: "yahoo",
    cash_and_equivalents: cash,
    short_term_investments: Math.max(cashAndStInv - cash, 0),
    total_current_assets: tsn(row, "currentAssets"),
    total_non_current_assets: tsn(row, "totalNonCurrentAssets"),
    total_assets: tsn(row, "totalAssets"),
    total_current_liabilities: tsn(row, "currentLiabilities"),
    long_term_debt: tsn(row, "longTermDebt"),
    total_non_current_liabilities: tsn(
      row,
      "totalNonCurrentLiabilitiesNetMinorityInterest"
    ),
    total_liabilities: tsn(row, "totalLiabilitiesNetMinorityInterest"),
    total_equity: tsn(row, "stockholdersEquity"),
    retained_earnings: tsn(row, "retainedEarnings"),
    shares_outstanding: tsn(row, "ordinarySharesNumber"),
  };
}

// ─────────────────────────────────────────────────────────
// Cash Flow Statement — fundamentalsTimeSeries mapper
// ─────────────────────────────────────────────────────────

function mapTsCashFlowRow(
  row: Record<string, unknown>,
  isAnnual: boolean
): CashFlowStatement {
  const date = parseTimeSeriesDate(row.date);
  return {
    period: toPeriodLabel(date, isAnnual),
    date: toDateString(date),
    currency: "USD",
    source: "yahoo",
    operating_cash_flow: tsn(row, "operatingCashFlow"),
    capital_expenditures: tsn(row, "capitalExpenditure"),
    free_cash_flow: tsn(row, "freeCashFlow"),
    dividends_paid: tsn(row, "cashDividendsPaid"),
    share_repurchases: tsn(row, "repurchaseOfCapitalStock"),
    net_investing: tsn(row, "investingCashFlow"),
    net_financing: tsn(row, "financingCashFlow"),
    net_change_in_cash: tsn(row, "changesInCash"),
  };
}

// ─────────────────────────────────────────────────────────
// Full Financials — fundamentalsTimeSeries mapper
// ─────────────────────────────────────────────────────────

/**
 * Filter rows that have the sentinel field, sort oldest-first, and map to domain type.
 */
function filterSortMap<T>(
  rows: Record<string, unknown>[],
  requiredField: string,
  mapper: (row: Record<string, unknown>, isAnnual: boolean) => T,
  isAnnual: boolean
): T[] {
  return rows
    .filter((row) => isSubstantialRow(row, requiredField))
    .sort((a, b) => {
      const da = parseTimeSeriesDate(a.date).getTime();
      const db = parseTimeSeriesDate(b.date).getTime();
      return da - db; // oldest first
    })
    .map((row) => mapper(row, isAnnual));
}

/**
 * Map fundamentalsTimeSeries data → CompanyFinancials domain type.
 * Replaces the deprecated quoteSummary-based mapToCompanyFinancials.
 */
export function mapTimeSeriesFinancials(
  ticker: string,
  data: TimeSeriesFinancialsCache
): CompanyFinancials {
  return {
    ticker: ticker.toUpperCase(),
    income_statement: {
      annual: data.income.annual
        .filter((row) => isSubstantialIncomeRow(row))
        .sort((a, b) => {
          const da = parseTimeSeriesDate(a.date).getTime();
          const db = parseTimeSeriesDate(b.date).getTime();
          return da - db;
        })
        .map((row) => mapTsIncomeRow(row, true)),
      quarterly: data.income.quarterly
        .filter((row) => isSubstantialIncomeRow(row))
        .sort((a, b) => {
          const da = parseTimeSeriesDate(a.date).getTime();
          const db = parseTimeSeriesDate(b.date).getTime();
          return da - db;
        })
        .map((row) => mapTsIncomeRow(row, false)),
    },
    balance_sheet: {
      annual: filterSortMap(
        data.balance.annual,
        "totalAssets",
        mapTsBalanceRow,
        true
      ),
      quarterly: filterSortMap(
        data.balance.quarterly,
        "totalAssets",
        mapTsBalanceRow,
        false
      ),
    },
    cash_flow: {
      annual: filterSortMap(
        data.cashflow.annual,
        "operatingCashFlow",
        mapTsCashFlowRow,
        true
      ),
      quarterly: filterSortMap(
        data.cashflow.quarterly,
        "operatingCashFlow",
        mapTsCashFlowRow,
        false
      ),
    },
  };
}
