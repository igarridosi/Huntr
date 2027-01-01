/**
 * Yahoo Finance Data Service.
 *
 * Server-only module — uses yahoo-finance2 which requires Node.js.
 * All calls go through the Supabase cache layer (24h TTL) to avoid
 * hitting Yahoo rate limits.
 *
 * Architecture:
 *   1. Check Supabase cache for existing data.
 *   2. On miss/stale → call yahoo-finance2 → map to domain types → cache.
 *   3. Return clean domain types to the caller.
 *
 * This file should only be imported in Server Components, Server Actions,
 * or API Route Handlers — NEVER in Client Components.
 */

import type { ReportedQuarter } from "@/lib/transcripts/periods";
import YahooFinance from "yahoo-finance2";
import type {
  YahooQuoteSummaryResult,
  TimeSeriesFinancialsCache,
  FundamentalsTimeSeriesRow,
} from "@/types/yahoo";
import type {
  StockProfile,
  StockQuote,
  MarketIndexQuote,
  EarningsHistoryPoint,
  EarningsInsight,
  StockLookup,
} from "@/types/stock";
import type { CompanyFinancials } from "@/types/financials";
import { NEWS_ASSETS, type NewsItem } from "@/lib/market-news";
import { buildTickerLogoUrl } from "@/lib/logo";
import {
  getFinancialsFromAlphaVantage,
} from "@/lib/api/alphavantage";
import { repairAlphaFinancials } from "@/lib/api/alpha-repair";
import { getFiledPerShareFacts } from "@/lib/api/sec-edgar";
import {
  COMPLETION_VERSION,
  buybackFraction,
  countIsWholeCompany,
  estimateEps,
  fillFromFilings,
  hasPerShareFigures,
  mergeWithCached,
} from "@/lib/api/statement-gaps";
import {
  mapToStockProfile,
  mapToStockQuote,
  mapTimeSeriesFinancials,
} from "./mappers";
import {
  getCachedData,
  getCachedDataState,
  setCachedData,
  isCacheablePayload,
  withSingleFlight,
} from "./cache";

// ─────────────────────────────────────────────────────────
// yahoo-finance2 v3 requires instantiation
// ─────────────────────────────────────────────────────────

const yahooFinance = new YahooFinance({ suppressNotices: ["yahooSurvey"] });

type YahooChartClient = {
  chart: (
    symbol: string,
    options: { period1: string; period2: string; interval: string }
  ) => Promise<{ quotes?: unknown } | unknown>;
};

const yahooChartClient = yahooFinance as unknown as YahooChartClient;

/**
 * Daily/interval price rows for a symbol.
 *
 * This used to call the library's `historical()`, which stopped returning
 * anything at all: Yahoo now sends a null close on the most recent bar (the
 * session that has not settled yet), and `historical()` treats a partially
 * null result as corrupt and throws rather than handing back the rows it does
 * have. Every caller here wraps the call in a try/catch that falls back to an
 * empty series, so the failure surfaced as charts quietly reporting "no
 * historical data" instead of as an error.
 *
 * `chart()` returns the same rows and leaves the judgement to us, which is the
 * right split - a null close on today's incomplete bar is normal, not a reason
 * to discard five years of history. Rows without a usable close are dropped
 * here so every caller downstream sees the shape `historical()` used to give.
 */
async function fetchPriceRows(
  symbol: string,
  options: { period1: string; period2: string; interval: string }
): Promise<Array<Record<string, unknown>>> {
  const response = await yahooChartClient.chart(symbol, options);
  const quotes = (response as { quotes?: unknown })?.quotes;
  if (!Array.isArray(quotes)) return [];

  return (quotes as Array<Record<string, unknown>>).filter((row) => {
    const close = row?.close;
    return typeof close === "number" && Number.isFinite(close) && close > 0;
  });
}

const SUPPRESSED_YAHOO_MESSAGES = [
  "Could not determine entry type",
  "historical() is deprecated",
  "Using historical() is deprecated",
  "deprecated historical",
] as const;

function isSuppressedYahooMessage(args: unknown[]): boolean {
  const first = args[0];
  if (typeof first !== "string") return false;
  const message = first.toLowerCase();
  return SUPPRESSED_YAHOO_MESSAGES.some((entry) =>
    message.includes(entry.toLowerCase())
  );
}

async function withSuppressedYahooWarnings<T>(operation: () => Promise<T>): Promise<T> {
  const originalLog = console.log;
  const originalWarn = console.warn;

  console.log = (...args: unknown[]) => {
    if (isSuppressedYahooMessage(args)) return;
    originalLog(...args);
  };

  console.warn = (...args: unknown[]) => {
    if (isSuppressedYahooMessage(args)) return;
    originalWarn(...args);
  };

  try {
    return await operation();
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
}

// ─────────────────────────────────────────────────────────
// Module sets for each data type
// ─────────────────────────────────────────────────────────

/** Modules needed for StockProfile */
const PROFILE_MODULES = [
  "price",
  "summaryProfile",
] as const;

/** Modules needed for StockQuote */
const QUOTE_MODULES = [
  "price",
  "summaryDetail",
  "defaultKeyStatistics",
  "calendarEvents",
  "financialData",
] as const;

/** Combined profile + quote modules (for getFullStockData) */
const PROFILE_QUOTE_MODULES = [
  ...new Set([...PROFILE_MODULES, ...QUOTE_MODULES]),
] as const;

const EARNINGS_INSIGHT_MODULES = [
  "price",
  "summaryProfile",
  "calendarEvents",
  "earnings",
  "earningsHistory",
  "earningsTrend",
  "financialData",
] as const;

// ─────────────────────────────────────────────────────────
// Cache TTLs (in ms)
// ─────────────────────────────────────────────────────────

const TTL = {
  PROFILE: 7 * 24 * 60 * 60 * 1000,   // 7 days — rarely changes
  QUOTE: 5 * 60 * 1000,                // 5 minutes — price data
  INDICES: 10 * 1000,                  // 10 seconds — market indices (near real-time)
  PERFORMANCE: 30 * 60 * 1000,         // 30 minutes — period performance
  INTRADAY_TREND: 2 * 60 * 1000,       // 2 minutes — watchlist sparkline
  BUYBACK: 24 * 60 * 60 * 1000,        // 24 hours — capital allocation changes slowly
  NEWS: 15 * 60 * 1000,                // 15 minutes — headlines behind the day's moves
  EARNINGS_INSIGHT: 8 * 60 * 60 * 1000, // 8 hours — estimates/last results
  FINANCIALS: 24 * 60 * 60 * 1000,     // 24 hours — earnings cycle
  FINANCIALS_ALPHA: 12 * 60 * 60 * 1000, // 12 hours — refresh quickly after earnings releases
} as const;

const SWR = {
  PROFILE: 30 * 24 * 60 * 60 * 1000,       // Serve stale profile while refreshing for up to 30 days.
  QUOTE: 60 * 1000,                         // Keep quote responsive during refresh spikes.
  INDICES: 30 * 1000,                       // Avoid blocking header on tiny expiry windows.
  FINANCIALS: 7 * 24 * 60 * 60 * 1000,      // Reserved for optional non-KPI Yahoo financial cache flows.
  FINANCIALS_ALPHA: 24 * 60 * 60 * 1000,    // AlphaVantage cache used as KPI source of truth.
} as const;

const MARKET_INDICES = [
  { symbol: "^DJI", label: "Dow Jones" },
  { symbol: "^GSPC", label: "S&P 500" },
  { symbol: "^IXIC", label: "Nasdaq" },
] as const;

interface SwrResourceOptions<T> {
  ticker: string;
  cacheKey: string;
  ttlMs: number;
  staleWhileRevalidateMs: number;
  fetchFresh: () => Promise<T | null>;
  isUsable?: (value: T | null) => value is T;
  /** False for a value worth serving but written under older rules: it is refreshed as if it were stale. */
  isCurrent?: (value: T) => boolean;
  onRefreshError?: (error: unknown) => void;
}

/**
 * The default usability test: content, not just presence.
 *
 * It used to be `!= null`, which meant an empty array or an empty object
 * counted as a good answer and got cached. That is how a broken fetch became
 * a permanent one for `financials`, and the same default still governed
 * `profile`, `quote` and `indices`. Checking content by default means a
 * resource has to opt in to accepting emptiness rather than opt out of
 * caching it.
 */
function hasValue<T>(value: T | null | undefined): value is T {
  return isCacheablePayload(value);
}

/**
 * Yahoo's own words for a symbol it does not know. Nothing else counts: a
 * throttle, a timeout, a 404 page or a payload that fails validation says
 * nothing about whether the company exists.
 */
function saysSymbolIsUnknown(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("Quote not found for symbol:");
}

/** The value, or null for whatever reason: for callers that only show it. */
async function resolveWithSWR<T>(options: SwrResourceOptions<T>): Promise<T | null> {
  return (await lookupWithSWR(options)).data;
}

/** The value, or why there is none: for callers that decide something on it. */
async function lookupWithSWR<T>(options: SwrResourceOptions<T>): Promise<StockLookup<T>> {
  const normalizedTicker = options.ticker.toUpperCase();
  const isUsable = options.isUsable ?? ((value: T | null): value is T => hasValue(value));

  const cached = await getCachedDataState<T>(
    normalizedTicker,
    options.cacheKey,
    options.ttlMs,
    options.staleWhileRevalidateMs
  );

  const refresh = async (): Promise<StockLookup<T>> =>
    withSingleFlight(`${normalizedTicker}:${options.cacheKey}:refresh`, async () => {
      try {
        const fresh = await options.fetchFresh();
        if (isUsable(fresh)) {
          await setCachedData(normalizedTicker, options.cacheKey, fresh);
          return { status: "found", data: fresh };
        }
        // An empty answer is not a "no".
        return { status: "unavailable", data: null };
      } catch (error) {
        options.onRefreshError?.(error);
        return { status: saysSymbolIsUnknown(error) ? "missing" : "unavailable", data: null };
      }
    });

  const isCurrent = (value: T) => options.isCurrent?.(value) ?? true;
  if (cached.status === "fresh" && isUsable(cached.data) && isCurrent(cached.data)) {
    return { status: "found", data: cached.data };
  }

  if (cached.status !== "miss" && isUsable(cached.data)) {
    void refresh();
    return { status: "found", data: cached.data };
  }

  const fresh = await refresh();
  if (fresh.status === "found") return fresh;

  return isUsable(cached.data) ? { status: "found", data: cached.data } : fresh;
}

// ─────────────────────────────────────────────────────────
// Internal: Raw Yahoo fetcher
// ─────────────────────────────────────────────────────────

/**
 * Fetch quoteSummary from Yahoo for the given modules.
 * Returns the raw YahooQuoteSummaryResult (typed to our subset).
 */
async function fetchFromYahoo(
  ticker: string,
  modules: readonly string[]
): Promise<YahooQuoteSummaryResult> {
  const result = await yahooFinance.quoteSummary(ticker, {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    modules: modules as any,
  });

  // yahoo-finance2 returns the result directly as a typed object
  return result as unknown as YahooQuoteSummaryResult;
}

// ─────────────────────────────────────────────────────────
// Internal: Yahoo financials (fundamentalsTimeSeries)
// ─────────────────────────────────────────────────────────

async function fetchTimeSeriesModule(
  ticker: string,
  module: string,
  periodType: "annual" | "quarterly"
): Promise<FundamentalsTimeSeriesRow[]> {
  try {
    const now = new Date();
    const period2 = `${now.getFullYear() + 1}-12-31`;

    const result: unknown = await withSuppressedYahooWarnings(async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return await (yahooFinance as any).fundamentalsTimeSeries(
        ticker,
        {
          period1: "2005-01-01",
          period2,
          type: periodType,
          module,
        },
        { validateResult: false }
      );
    });

    return Array.isArray(result) ? result : [];
  } catch (error) {
    console.error(
      `[Yahoo] fundamentalsTimeSeries(${ticker}, ${module}, ${periodType}) failed:`,
      error
    );
    return [];
  }
}

async function completeStatements(
  ticker: string,
  fresh: { annual: FundamentalsTimeSeriesRow[]; quarterly: FundamentalsTimeSeriesRow[] }
): Promise<{ annual: FundamentalsTimeSeriesRow[]; quarterly: FundamentalsTimeSeriesRow[] }> {
  if (fresh.annual.length === 0) return fresh;

  // Whatever its age: a period that closed does not go out of date.
  const cached = await getCachedDataState<TimeSeriesFinancialsCache>(ticker, "financials-v2", Number.POSITIVE_INFINITY);
  let { annual, quarterly } = mergeWithCached(fresh, cached.data);
  const incomplete = () => ![...annual, ...quarterly].every(hasPerShareFigures);
  if (!incomplete()) return { annual, quarterly };

  const [facts, basis] = await Promise.all([
    getFiledPerShareFacts(ticker).catch(() => null),
    getShareBasis(ticker).catch(() => null),
  ]);
  // Without the splits a filed EPS cannot be put on today's shares.
  if (basis) {
    annual = fillFromFilings(annual, "annual", facts, basis.splits);
    quarterly = fillFromFilings(quarterly, "quarterly", facts, basis.splits);
  }
  if (incomplete() && countIsWholeCompany([...annual, ...quarterly], basis?.sharesNow ?? null)) {
    annual = estimateEps(annual);
    quarterly = estimateEps(quarterly);
  }
  return { annual, quarterly };
}

/**
 * Every statement, in one call per period type.
 *
 * This used to ask for "financials", "balance-sheet" and "cash-flow"
 * separately. The library rejects all three - `option module invalid` - so
 * every request threw, each was caught and turned into an empty array, and the
 * financials resolved to null. Nothing surfaced: the Auto-Populate button
 * simply vanished and the model never filled, because `canPopulate` requires
 * financials that were never going to arrive.
 *
 * `all` is the accepted value and returns the three statements' fields
 * together, which the mappers already pick apart by field name. So the same
 * rows are handed to each statement and each takes what it recognises.
 *
 * Yahoo drops fields without notice, so the answer is completed before it is
 * cached: see lib/api/statement-gaps.ts for what may fill a gap, and in
 * which order. The filings are only read when something is missing.
 */
async function fetchAllFinancialTimeSeries(
  ticker: string
): Promise<TimeSeriesFinancialsCache> {
  const [freshAnnual, freshQuarterly] = await Promise.all([
    fetchTimeSeriesModule(ticker, "all", "annual"),
    fetchTimeSeriesModule(ticker, "all", "quarterly"),
  ]);
  const { annual, quarterly } = await completeStatements(ticker, { annual: freshAnnual, quarterly: freshQuarterly });

  return {
    completion: COMPLETION_VERSION,
    income: { annual, quarterly },
    balance: { annual, quarterly },
    cashflow: { annual, quarterly },
  };
}

// ─────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────

/**
 * Get the stock profile for a ticker.
 * Checks cache first; on miss, fetches from Yahoo and caches.
 *
 * @param ticker - Stock symbol (e.g. "AAPL", "MSFT")
 * @returns StockProfile or null if ticker not found
 */
export async function getProfile(ticker: string): Promise<StockProfile | null> {
  return (await lookupProfile(ticker)).data;
}

/** `getProfile`, telling a company that does not exist from a failed read. */
export async function lookupProfile(ticker: string): Promise<StockLookup<StockProfile>> {
  const key = ticker.toUpperCase();

  const raw = await lookupWithSWR<YahooQuoteSummaryResult>({
    ticker: key,
    cacheKey: "profile",
    ttlMs: TTL.PROFILE,
    staleWhileRevalidateMs: SWR.PROFILE,
    fetchFresh: () => fetchFromYahoo(key, PROFILE_MODULES),
    onRefreshError: (error) => {
      console.error(`[Yahoo] Failed to fetch profile for ${key}:`, error);
    },
  });

  return raw.status === "found" ? { status: "found", data: mapToStockProfile(key, raw.data) } : raw;
}

/**
 * Get the stock price/quote for a ticker.
 * Uses shorter TTL (5 min) since price data changes frequently.
 *
 * @param ticker - Stock symbol
 * @returns StockQuote or null if not found
 */
export async function getPrice(ticker: string): Promise<StockQuote | null> {
  return (await lookupPrice(ticker)).data;
}

/** `getPrice`, telling a company that does not exist from a failed read. */
export async function lookupPrice(ticker: string): Promise<StockLookup<StockQuote>> {
  const key = ticker.toUpperCase();

  const raw = await lookupWithSWR<YahooQuoteSummaryResult>({
    ticker: key,
    cacheKey: "quote",
    ttlMs: TTL.QUOTE,
    staleWhileRevalidateMs: SWR.QUOTE,
    fetchFresh: () => fetchFromYahoo(key, QUOTE_MODULES),
    onRefreshError: (error) => {
      console.error(`[Yahoo] Failed to fetch quote for ${key}:`, error);
    },
  });

  return raw.status === "found" ? { status: "found", data: mapToStockQuote(key, raw.data) } : raw;
}

/**
 * Get full financial statements (Income, Balance, CashFlow) for a ticker.
 * KPI source of truth is AlphaVantage only.
 * If AlphaVantage is unavailable, returns null (no Yahoo fallback for KPI integrity).
 *
 * @param ticker - Stock symbol
 * @returns CompanyFinancials or null if not found
 */
export async function getFinancials(
  ticker: string,
  options?: { preferAlphaVantage?: boolean }
): Promise<CompanyFinancials | null> {
  const key = ticker.toUpperCase();
  const preferAlphaVantage = options?.preferAlphaVantage ?? true;
  const alphaVantageApiKey = process.env.ALPHAVANTAGE_API_KEY?.trim();

  // Same reasoning as below: an empty set of statements is a valid shape and a
  // useless answer, and caching it locks the ticker out until the TTL expires.
  const isFinancialsShape = (
    value: CompanyFinancials | null
  ): value is CompanyFinancials => {
    return (
      value !== null &&
      Array.isArray(value.income_statement?.annual) &&
      Array.isArray(value.balance_sheet?.annual) &&
      Array.isArray(value.cash_flow?.annual) &&
      value.income_statement.annual.length > 0
    );
  };

  /**
   * Shape *and* substance.
   *
   * This used to check only that the six arrays existed. An upstream failure
   * produces six empty arrays, which is a perfectly valid shape - so the empty
   * result passed the check, got written to the cache, and was then served as
   * fresh for the whole TTL. That is how a transient outage became a permanent
   * one: the fix to the fetch landed and changed nothing, because nothing was
   * fetching any more.
   *
   * Requiring at least one annual row means an empty result can never cache
   * itself, and a repaired fetch takes effect on the next request.
   */
  const isTimeSeriesShape = (
    value: TimeSeriesFinancialsCache | null
  ): value is TimeSeriesFinancialsCache => {
    return (
      value !== null &&
      Array.isArray(value.income?.annual) &&
      Array.isArray(value.income?.quarterly) &&
      Array.isArray(value.balance?.annual) &&
      Array.isArray(value.balance?.quarterly) &&
      Array.isArray(value.cashflow?.annual) &&
      Array.isArray(value.cashflow?.quarterly) &&
      value.income.annual.length > 0 &&
      value.balance.annual.length > 0 &&
      value.cashflow.annual.length > 0
    );
  };

  if (!alphaVantageApiKey || !preferAlphaVantage) {
    const yahooRaw = await resolveWithSWR<TimeSeriesFinancialsCache>({
      ticker: key,
      cacheKey: "financials-v2",
      ttlMs: TTL.FINANCIALS,
      staleWhileRevalidateMs: SWR.FINANCIALS,
      fetchFresh: async () => fetchAllFinancialTimeSeries(key),
      isUsable: isTimeSeriesShape,
      isCurrent: (value) => value.completion === COMPLETION_VERSION,
      onRefreshError: (error) => {
        console.error(`[Yahoo] Failed to fetch financials for ${key}:`, error);
      },
    });

    return yahooRaw ? mapTimeSeriesFinancials(key, yahooRaw) : null;
  }

  const alphaPromise = resolveWithSWR<CompanyFinancials>({
    ticker: key,
    cacheKey: "financials-alpha-v2",
    ttlMs: TTL.FINANCIALS_ALPHA,
    staleWhileRevalidateMs: SWR.FINANCIALS_ALPHA,
    fetchFresh: async () => getFinancialsFromAlphaVantage(key, alphaVantageApiKey),
    isUsable: isFinancialsShape,
    onRefreshError: (error) => {
      const message = error instanceof Error ? error.message : String(error);
      if (/throttled|cooldown|rate limit/i.test(message)) {
        console.info(`[AlphaVantage] Throttled for ${key}. Falling back to Yahoo for this request.`);
        return;
      }

      console.warn(`[AlphaVantage] Failed to fetch financials for ${key}: ${message}`);
    },
  });

  const alphaFinancials = repairAlphaFinancials(await alphaPromise);

  if (!alphaFinancials) {
    console.warn(
      `[AlphaVantage] Financials unavailable for ${key}. Yahoo fallback disabled while Alpha key is configured.`
    );
  }

  return alphaFinancials;
}

/**
 * Fetch ALL data at once (profile + quote + financials).
 * Profile/Quote use quoteSummary; Financials use fundamentalsTimeSeries.
 * Both run in parallel for maximum efficiency.
 *
 * Useful for the initial load of a ticker detail page.
 *
 * @param ticker - Stock symbol
 * @returns Object with profile, quote, and financials (any can be null on partial failure)
 */
export async function getFullStockData(ticker: string): Promise<{
  profile: StockProfile | null;
  quote: StockQuote | null;
  financials: CompanyFinancials | null;
}> {
  const key = ticker.toUpperCase();

  const refreshProfileQuote = async (): Promise<YahooQuoteSummaryResult | null> => {
    return withSingleFlight(`${key}:profile-quote:refresh`, async () => {
      try {
        const profileQuoteRaw = await fetchFromYahoo(key, PROFILE_QUOTE_MODULES);
        await Promise.all([
          setCachedData(key, "profile", profileQuoteRaw),
          setCachedData(key, "quote", profileQuoteRaw),
        ]);
        return profileQuoteRaw;
      } catch (error) {
        console.error(`[Yahoo] Failed to refresh full payload for ${key}:`, error);
        return null;
      }
    });
  };

  try {
    const [profileLookup, quoteLookup, financials] = await Promise.all([
      getCachedDataState<YahooQuoteSummaryResult>(
        key,
        "profile",
        TTL.PROFILE,
        SWR.PROFILE
      ),
      getCachedDataState<YahooQuoteSummaryResult>(
        key,
        "quote",
        TTL.QUOTE,
        SWR.QUOTE
      ),
      getFinancials(key),
    ]);

    let profileRaw = profileLookup.data;
    let quoteRaw = quoteLookup.data;

    const hasStaleData =
      profileLookup.status === "stale" || quoteLookup.status === "stale";
    if (hasStaleData && profileRaw && quoteRaw) {
      void refreshProfileQuote();
    }

    const requiresBlockingRefresh =
      profileLookup.status === "miss" ||
      quoteLookup.status === "miss" ||
      !profileRaw ||
      !quoteRaw;

    if (requiresBlockingRefresh) {
      const refreshed = await refreshProfileQuote();
      profileRaw = profileRaw ?? refreshed;
      quoteRaw = quoteRaw ?? refreshed;
    }

    return {
      profile: profileRaw ? mapToStockProfile(key, profileRaw) : null,
      quote: quoteRaw ? mapToStockQuote(key, quoteRaw) : null,
      financials,
    };
  } catch (error) {
    console.error(`[Yahoo] Failed to fetch full data for ${key}:`, error);
    return { profile: null, quote: null, financials: null };
  }
}

/**
 * Batch-fetch quotes for multiple tickers using yahoo-finance2's quote().
 * Much more efficient than calling getPrice() for each ticker individually.
 *
 * @param tickers - Array of stock symbols
 * @returns Array of StockQuote objects (only successfully fetched ones)
 */
/** Whether a batch quote row's price and statements are in the same currency. */
function oneCurrency(r: Record<string, unknown>): boolean {
  const quoted = typeof r.currency === "string" ? r.currency : null;
  const reported = typeof r.financialCurrency === "string" ? r.financialCurrency : null;
  return !quoted || !reported || quoted === reported;
}

/** A finite number, or null. */
function finiteOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export async function getBatchQuotes(
  tickers: string[]
): Promise<StockQuote[]> {
  if (tickers.length === 0) return [];

  const toTimestampMs = (value: unknown): number | null => {
    if (value == null) return null;
    if (typeof value === "number") {
      const ms = value < 1e12 ? value * 1000 : value;
      return Number.isFinite(ms) ? ms : null;
    }
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value.getTime();
    }
    if (typeof value === "string") {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? null : date.getTime();
    }
    return null;
  };

  const toIsoDate = (value: unknown): string | null => {
    if (value == null) return null;
    if (typeof value === "number") {
      const ms = value < 1e12 ? value * 1000 : value;
      const date = new Date(ms);
      return Number.isNaN(date.getTime()) ? null : date.toISOString().split("T")[0];
    }
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value.toISOString().split("T")[0];
    }
    if (typeof value === "string") {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? null : date.toISOString().split("T")[0];
    }
    return null;
  };

  const extractNextEarningsDate = (row: Record<string, unknown>): string | null => {
    const now = Date.now();

    const candidates = [
      row.earningsTimestampStart,
      row.earningsTimestampEnd,
      row.earningsTimestamp,
    ]
      .map((value) => toIsoDate(value))
      .filter((value): value is string => !!value)
      .map((value) => new Date(`${value}T00:00:00Z`))
      .filter((value) => !Number.isNaN(value.getTime()));

    const future = candidates
      .filter((value) => value.getTime() >= now - 12 * 60 * 60 * 1000)
      .sort((a, b) => a.getTime() - b.getTime());

    if (future.length > 0) {
      return future[0].toISOString().split("T")[0];
    }

    const earningsDate = row.earningsDate;
    if (Array.isArray(earningsDate)) {
      const parsed = earningsDate
        .map((entry) => toIsoDate(entry))
        .filter((entry): entry is string => !!entry)
        .sort();

      const future = parsed.find((entry) => {
        const ts = new Date(`${entry}T00:00:00Z`).getTime();
        return Number.isFinite(ts) && ts >= now - 12 * 60 * 60 * 1000;
      });

      return future ?? parsed[parsed.length - 1] ?? null;
    }

    return candidates.length > 0
      ? candidates.sort((a, b) => b.getTime() - a.getTime())[0]
          .toISOString()
          .split("T")[0]
      : toIsoDate(earningsDate);
  };

  const extractEarningsTiming = (
    row: Record<string, unknown>
  ): "Before Open" | "After Close" | "Time TBD" => {
    const now = Date.now();
    const candidates = [
      toTimestampMs(row.earningsTimestampStart),
      toTimestampMs(row.earningsTimestampEnd),
      toTimestampMs(row.earningsTimestamp),
    ].filter((value): value is number => value != null);

    if (candidates.length === 0) return "Time TBD";

    const future = candidates
      .filter((value) => value >= now - 12 * 60 * 60 * 1000)
      .sort((a, b) => a - b);

    const pickedTs = future[0] ?? candidates.sort((a, b) => b - a)[0];
    const hourUtc = new Date(pickedTs).getUTCHours();

    if (hourUtc <= 14) return "Before Open";
    if (hourUtc >= 20) return "After Close";
    return "Time TBD";
  };

  /**
   * After a report, Yahoo moves earningsTimestampStart/End to the next
   * quarter's (estimated) date but leaves earningsTimestamp on the report
   * that just happened: on 2 Oct NKE read 1 Oct for earningsTimestamp and
   * 17 Dec for the other two. That past timestamp is the last report.
   */
  const extractLastEarnings = (
    row: Record<string, unknown>
  ): { date: string | null; timing: "Before Open" | "After Close" | "Time TBD" } => {
    const ts = toTimestampMs(row.earningsTimestamp);
    if (ts == null || ts > Date.now()) return { date: null, timing: "Time TBD" };
    const hourUtc = new Date(ts).getUTCHours();
    return {
      date: new Date(ts).toISOString().split("T")[0],
      timing: hourUtc <= 14 ? "Before Open" : hourUtc >= 20 ? "After Close" : "Time TBD",
    };
  };

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const raw: any = await yahooFinance.quote(tickers);
    const results: Record<string, unknown>[] = Array.isArray(raw) ? raw : [raw];

    const quotes: StockQuote[] = results
      .filter((r) => r != null && typeof r.symbol === "string")
      .map((r: Record<string, unknown>) => {
        // beta: Yahoo returns 0 for some stocks; use null to distinguish "no data"
        const rawBeta = r.beta as number | null | undefined;
        const beta =
          typeof rawBeta === "number" && Number.isFinite(rawBeta) && rawBeta !== 0
            ? rawBeta
            : 0;

        // revenueGrowth: available in the batch quote response for many stocks
        const rawRevGrowth = (r.revenueGrowth ?? r.revenue_growth) as number | null | undefined;
        const revenue_growth =
          typeof rawRevGrowth === "number" && Number.isFinite(rawRevGrowth)
            ? rawRevGrowth
            : undefined;

        // earningsGrowth: similar
        const rawEarningsGrowth = (r.earningsGrowth ?? r.earnings_growth) as number | null | undefined;
        const earnings_growth =
          typeof rawEarningsGrowth === "number" && Number.isFinite(rawEarningsGrowth)
            ? rawEarningsGrowth
            : undefined;

        return {
          ticker: r.symbol as string,
          price: (r.regularMarketPrice as number) ?? 0,
          current_volume: (r.regularMarketVolume as number) ?? 0,
          day_change: (r.regularMarketChange as number) ?? 0,
          day_change_percent: computeIntradayPercentFromQuoteRow(r),
          next_earnings_date: extractNextEarningsDate(r),
          earnings_timing: extractEarningsTiming(r),
          last_earnings_date: extractLastEarnings(r).date,
          last_earnings_timing: extractLastEarnings(r).timing,
          market_cap: (r.marketCap as number) ?? 0,
          shares_outstanding: (r.sharesOutstanding as number) ?? 0,
          pe_ratio: (r.trailingPE as number) ?? 0,
          dividend_yield: ((r.dividendYield as number) ?? 0) / 100,
          fifty_two_week_high: (r.fiftyTwoWeekHigh as number) ?? 0,
          fifty_two_week_low: (r.fiftyTwoWeekLow as number) ?? 0,
          avg_volume:
            (r.averageDailyVolume3Month as number) ??
            (r.averageDailyVolume10Day as number) ??
            0,
          beta,
          revenue_growth,
          earnings_growth,
          // For foreign listings Yahoo divides a dollar price by book value and
          // forward EPS in the home currency (ASML's P/B read 1,497x, EC's
          // 0.01x), so these are only kept when both are in one currency.
          forward_pe: oneCurrency(r) ? finiteOrNull(r.forwardPE) : null,
          price_to_book: oneCurrency(r) ? finiteOrNull(r.priceToBook) : null,
          eps_ttm: finiteOrNull(r.epsTrailingTwelveMonths),
          eps_forward: oneCurrency(r) ? finiteOrNull(r.epsForward) : null,
          fifty_day_average: finiteOrNull(r.fiftyDayAverage),
          two_hundred_day_average: finiteOrNull(r.twoHundredDayAverage),
          // Yahoo sends this one in percent points.
          fifty_two_week_change: finiteOrNull(r.fiftyTwoWeekChangePercent) === null ? null : (r.fiftyTwoWeekChangePercent as number) / 100,
          // "1.5 - Buy" → 1.5
          analyst_rating: typeof r.averageAnalystRating === "string" ? finiteOrNull(parseFloat(r.averageAnalystRating)) : null,
        };
      });

    return quotes;
  } catch (error) {
    console.error(`[Yahoo] Batch quote failed for ${tickers.length} tickers:`, error);
    return [];
  }
}

/**
 * Fetch main US market indices in real time for header mini-cards.
 */
export async function getMarketIndices(): Promise<MarketIndexQuote[]> {
  const cacheKey = "market-indices";
  const mapped = await resolveWithSWR<MarketIndexQuote[]>({
    ticker: cacheKey,
    cacheKey: "indices",
    ttlMs: TTL.INDICES,
    staleWhileRevalidateMs: SWR.INDICES,
    fetchFresh: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const raw: any = await yahooFinance.quote(
        MARKET_INDICES.map((item) => item.symbol)
      );
      const rows: Record<string, unknown>[] = Array.isArray(raw) ? raw : [raw];

      return MARKET_INDICES.map((idx) => {
        const match = rows.find((row) => row.symbol === idx.symbol) ?? {};
        const rawPct = (match.regularMarketChangePercent as number) ?? 0;
        const marketPrice = (match.regularMarketPrice as number) ?? 0;
        const dayChange = (match.regularMarketChange as number) ?? 0;
        const previousClose =
          (match.regularMarketPreviousClose as number) ??
          (marketPrice !== 0 ? marketPrice - dayChange : 0);

        let changePercent = 0;

        if (previousClose > 0 && Number.isFinite(dayChange)) {
          // Most reliable: derive true intraday % from change / previous close
          changePercent = dayChange / previousClose;
        } else if (Number.isFinite(rawPct)) {
          // Yahoo can return either 1.23 (percent points) or 0.0123 (ratio)
          changePercent = Math.abs(rawPct) > 1 ? rawPct / 100 : rawPct;
        }

        return {
          symbol: idx.symbol,
          label: idx.label,
          price: marketPrice,
          change_percent: changePercent,
        } satisfies MarketIndexQuote;
      });
    },
    isUsable: (value): value is MarketIndexQuote[] =>
      Array.isArray(value) && value.length === MARKET_INDICES.length,
    onRefreshError: (error) => {
      console.error("[Yahoo] Failed to fetch market indices:", error);
    },
  });

  if (mapped && mapped.length > 0) {
    return mapped;
  }

  return MARKET_INDICES.map((item) => ({
    symbol: item.symbol,
    label: item.label,
    price: 0,
    change_percent: 0,
  }));
}

/**
 * Gold, crude oil, the 10-year Treasury yield and bitcoin, for the Markets
 * row of the Insights news (their moves, beside their headlines). Cached a
 * minute: the row is read, not traded on.
 */
export async function getNewsAssets(): Promise<MarketIndexQuote[]> {
  const fresh = await resolveWithSWR<MarketIndexQuote[]>({
    ticker: "market-news-assets",
    cacheKey: "quotes",
    ttlMs: 60 * 1000,
    staleWhileRevalidateMs: 5 * 60 * 1000,
    fetchFresh: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const raw: any = await withSuppressedYahooWarnings(() => yahooFinance.quote(NEWS_ASSETS.map((a) => a.symbol)));
      const rows: Record<string, unknown>[] = Array.isArray(raw) ? raw : [raw];
      return NEWS_ASSETS.flatMap((asset) => {
        const row = rows.find((r) => r.symbol === asset.symbol);
        const price = Number(row?.regularMarketPrice);
        const change = Number(row?.regularMarketChange);
        const previous = Number(row?.regularMarketPreviousClose) || price - change;
        if (!Number.isFinite(price) || !Number.isFinite(change) || !(previous > 0)) return [];
        return [{ symbol: asset.symbol, label: asset.label, price, change_percent: change / previous } satisfies MarketIndexQuote];
      });
    },
    onRefreshError: (error) => console.error("[Yahoo] News assets failed:", error),
  });
  return fresh ?? [];
}

/**
 * Batch-fetch basic profiles for multiple tickers.
 * Uses the quote endpoint which includes name and exchange info.
 *
 * @param tickers - Array of stock symbols
 * @returns Array of partial StockProfile objects
 */
export async function getBatchProfiles(
  tickers: string[]
): Promise<StockProfile[]> {
  if (tickers.length === 0) return [];

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const raw: any = await yahooFinance.quote(tickers);
    const results: Record<string, unknown>[] = Array.isArray(raw) ? raw : [raw];

    const profiles: StockProfile[] = results
      .filter((r) => r != null && typeof r.symbol === "string")
      .map((r: Record<string, unknown>) => ({
        ticker: r.symbol as string,
        name: (r.longName as string) ?? (r.shortName as string) ?? (r.symbol as string),
        sector: "",
        industry: "",
        exchange: (r.fullExchangeName as string) ?? (r.exchange as string) ?? "US",
        currency: (r.currency as string) ?? "USD",
        country: "US",
        description: "",
        logo_url: buildTickerLogoUrl((r.website as string) ?? null),
        website: "",
      }));

    return profiles;
  } catch (error) {
    console.error(`[Yahoo] Batch profiles failed:`, error);
    return [];
  }
}

function numFromUnknown(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  if (typeof value === "object" && value !== null) {
    const asRecord = value as Record<string, unknown>;
    return numFromUnknown(asRecord.raw ?? asRecord.fmt ?? null);
  }

  return null;
}

function parseQuarterLabelFromDate(date: Date): string {
  const q = Math.floor(date.getUTCMonth() / 3) + 1;
  return `Q${q} ${date.getUTCFullYear()}`;
}

function parseYahooHistoryRow(row: Record<string, unknown>): EarningsHistoryPoint | null {
  const quarterRaw = (row.quarter as Record<string, unknown> | undefined)?.raw ?? row.quarter;
  const quarterDate = new Date(String(quarterRaw ?? ""));
  const hasQuarterDate = !Number.isNaN(quarterDate.getTime());

  const rawEpsActual = numFromUnknown(row.epsActual);
  const epsEstimate = numFromUnknown(row.epsEstimate);
  const directSurprise = numFromUnknown(row.surprisePercent);
  const isFutureQuarter = hasQuarterDate && quarterDate.getTime() > Date.now();
  const epsActual =
    isFutureQuarter && rawEpsActual === 0 && epsEstimate != null
      ? null
      : rawEpsActual;
  const computedSurprise =
    epsActual != null && epsEstimate != null && Math.abs(epsEstimate) > 0
      ? ((epsActual - epsEstimate) / Math.abs(epsEstimate)) * 100
      : null;

  if (epsActual == null && epsEstimate == null) return null;

  return {
    quarter: hasQuarterDate ? parseQuarterLabelFromDate(quarterDate) : "Unknown",
    report_date: hasQuarterDate ? quarterDate.toISOString().slice(0, 10) : null,
    eps_actual: epsActual,
    eps_estimate: epsEstimate,
    revenue_estimate: null,
    revenue_actual: null,
    surprise_percent: directSurprise ?? computedSurprise,
  };
}

function parseTrendQuarterRows(rawTrend: unknown): EarningsHistoryPoint[] {
  if (!Array.isArray(rawTrend)) return [];

  return rawTrend
    .map((entry) => {
      if (!entry || typeof entry !== "object") return null;
      const row = entry as Record<string, unknown>;
      const period = String(row.period ?? "").toLowerCase();

      // Keep only quarterly periods (e.g. -1q, 0q, +1q).
      if (!period.includes("q")) return null;

      const endDateRaw = row.endDate;
      const endDate = new Date(String(endDateRaw ?? ""));
      if (Number.isNaN(endDate.getTime())) return null;

      const epsEstimate = numFromUnknown(
        (row.earningsEstimate as Record<string, unknown> | undefined)?.avg
      );
      const revenueEstimate = numFromUnknown(
        (row.revenueEstimate as Record<string, unknown> | undefined)?.avg
      );

      if (epsEstimate == null && revenueEstimate == null) return null;

      const point: EarningsHistoryPoint = {
        quarter: parseQuarterLabelFromDate(endDate),
        report_date: endDate.toISOString().slice(0, 10),
        eps_actual: null,
        eps_estimate: epsEstimate,
        revenue_estimate: revenueEstimate,
        revenue_actual: null,
        surprise_percent: null,
      };

      return point;
    })
    .filter((value): value is EarningsHistoryPoint => value !== null);
}

function parseEarningsChartQuarterRows(rawEarnings: unknown): EarningsHistoryPoint[] {
  if (!rawEarnings || typeof rawEarnings !== "object") return [];

  const quarterly = (
    (rawEarnings as Record<string, unknown>).earningsChart as Record<string, unknown> | undefined
  )?.quarterly;

  if (!Array.isArray(quarterly)) return [];

  return quarterly
    .map((entry) => {
      if (!entry || typeof entry !== "object") return null;
      const row = entry as Record<string, unknown>;

      const fiscalQuarter = row.fiscalQuarter;
      const normalizedQuarter =
        typeof fiscalQuarter === "string"
          ? fiscalQuarter.replace(/^([1-4])Q(\d{4})$/, "Q$1 $2")
          : null;

      const periodEndRaw = row.periodEndDate;
      const periodEndDate =
        typeof periodEndRaw === "number"
          ? new Date(periodEndRaw < 1e12 ? periodEndRaw * 1000 : periodEndRaw)
          : null;

      const quarter =
        normalizedQuarter ??
        (periodEndDate && !Number.isNaN(periodEndDate.getTime())
          ? parseQuarterLabelFromDate(periodEndDate)
          : null);

      if (!quarter) return null;

      const epsActual = numFromUnknown(row.actual);
      const epsEstimate = numFromUnknown(row.estimate);
      const surprise = numFromUnknown(row.surprisePct);

      const reportDateRaw = row.reportedDate;
      const reportDate =
        typeof reportDateRaw === "number"
          ? new Date(reportDateRaw < 1e12 ? reportDateRaw * 1000 : reportDateRaw)
          : null;

      const reportDateIso =
        reportDate && !Number.isNaN(reportDate.getTime())
          ? reportDate.toISOString().slice(0, 10)
          : periodEndDate && !Number.isNaN(periodEndDate.getTime())
            ? periodEndDate.toISOString().slice(0, 10)
            : null;

      const point: EarningsHistoryPoint = {
        quarter,
        report_date: reportDateIso,
        eps_actual: epsActual,
        eps_estimate: epsEstimate,
        revenue_estimate: null,
        revenue_actual: null,
        surprise_percent: surprise,
      };

      return point;
    })
    .filter((value): value is EarningsHistoryPoint => value !== null);
}

function parseFinancialsChartQuarterRows(rawEarnings: unknown): EarningsHistoryPoint[] {
  if (!rawEarnings || typeof rawEarnings !== "object") return [];

  const quarterly = (
    (rawEarnings as Record<string, unknown>).financialsChart as Record<string, unknown> | undefined
  )?.quarterly;

  if (!Array.isArray(quarterly)) return [];

  return quarterly
    .map((entry) => {
      if (!entry || typeof entry !== "object") return null;
      const row = entry as Record<string, unknown>;

      const fiscalQuarter = row.fiscalQuarter;
      const normalizedQuarter =
        typeof fiscalQuarter === "string"
          ? fiscalQuarter.replace(/^([1-4])Q(\d{4})$/, "Q$1 $2")
          : null;

      const periodEndRaw = row.periodEndDate;
      const periodEndDate =
        typeof periodEndRaw === "number"
          ? new Date(periodEndRaw < 1e12 ? periodEndRaw * 1000 : periodEndRaw)
          : null;

      const quarter =
        normalizedQuarter ??
        (periodEndDate && !Number.isNaN(periodEndDate.getTime())
          ? parseQuarterLabelFromDate(periodEndDate)
          : null);

      if (!quarter) return null;

      const revenue = numFromUnknown(row.revenue);
      if (revenue == null) return null;

      const reportDate =
        periodEndDate && !Number.isNaN(periodEndDate.getTime())
          ? periodEndDate.toISOString().slice(0, 10)
          : null;

      const point: EarningsHistoryPoint = {
        quarter,
        report_date: reportDate,
        eps_actual: null,
        eps_estimate: null,
        revenue_estimate: null,
        revenue_actual: revenue,
        surprise_percent: null,
      };

      return point;
    })
    .filter((value): value is EarningsHistoryPoint => value !== null);
}

function mergeEarningsHistoryRows(
  ...groups: EarningsHistoryPoint[][]
): EarningsHistoryPoint[] {
  const byQuarter = new Map<string, EarningsHistoryPoint>();

  for (const group of groups) {
    for (const row of group) {
      const existing = byQuarter.get(row.quarter);
      if (!existing) {
        byQuarter.set(row.quarter, { ...row });
        continue;
      }

      byQuarter.set(row.quarter, {
        quarter: row.quarter,
        report_date: existing.report_date ?? row.report_date,
        eps_actual: existing.eps_actual ?? row.eps_actual,
        eps_estimate: existing.eps_estimate ?? row.eps_estimate,
        revenue_estimate: existing.revenue_estimate ?? row.revenue_estimate ?? null,
        revenue_actual: existing.revenue_actual ?? row.revenue_actual ?? null,
        surprise_percent: existing.surprise_percent ?? row.surprise_percent,
      });
    }
  }

  return Array.from(byQuarter.values())
    .sort((a, b) => {
      const da = a.report_date ? new Date(`${a.report_date}T00:00:00Z`).getTime() : 0;
      const db = b.report_date ? new Date(`${b.report_date}T00:00:00Z`).getTime() : 0;
      return db - da;
    })
    .slice(0, 20);
}

function parseNextEarningsDate(data: YahooQuoteSummaryResult): string | null {
  const asAny = data as unknown as Record<string, unknown>;
  const events = (asAny.calendarEvents as Record<string, unknown> | undefined)?.earnings;
  const earnings = events as Record<string, unknown> | undefined;
  const earningsDate = (earnings?.earningsDate ?? []) as unknown;

  const parsed = Array.isArray(earningsDate)
    ? earningsDate
        .map((entry) => {
          if (entry == null) return null;
          if (entry instanceof Date) return Number.isNaN(entry.getTime()) ? null : entry.toISOString().slice(0, 10);
          if (typeof entry === "number") {
            const ms = entry < 1e12 ? entry * 1000 : entry;
            const date = new Date(ms);
            return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
          }
          if (typeof entry === "string") {
            const date = new Date(entry);
            return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
          }
          if (typeof entry === "object") {
            const value = (entry as Record<string, unknown>).raw ?? (entry as Record<string, unknown>).fmt;
            return typeof value === "string" ? value.slice(0, 10) : null;
          }
          return null;
        })
        .filter((value): value is string => value != null)
        .sort()
    : [];

  const now = Date.now();
  const future = parsed.find((value) => new Date(`${value}T00:00:00Z`).getTime() >= now);
  return future ?? parsed[parsed.length - 1] ?? null;
}

function parseEarningsTimingFromSummary(): "Before Open" | "After Close" | "Time TBD" {
  return "Time TBD";
}

function hasSufficientEpsHistory(insight: EarningsInsight): boolean {
  const history = insight.history ?? [];
  if (history.length < 10) return false;

  const reportedCount = history.filter((row) => row.eps_actual != null).length;
  const estimateCount = history.filter((row) => row.eps_estimate != null).length;

  // Require enough depth to avoid the "only ~5 quarters" degraded cache state.
  return reportedCount >= 10 && estimateCount >= 6;
}

export async function getEarningsInsight(ticker: string): Promise<EarningsInsight> {
  const key = ticker.toUpperCase();
  const cacheNamespace = "earnings-insight-v3";
  const cached = await getCachedData<EarningsInsight>(key, cacheNamespace, TTL.EARNINGS_INSIGHT);
  if (cached && hasSufficientEpsHistory(cached)) return cached;

  const empty: EarningsInsight = {
    ticker: key,
    company_name: null,
    next_earnings_date: null,
    earnings_timing: "Time TBD",
    est_eps: null,
    est_revenue: null,
    history: [],
    investor_relations_url: null,
    webcast_url: null,
    source: "none",
  };

  try {
    let raw: YahooQuoteSummaryResult;

    try {
      raw = await fetchFromYahoo(key, EARNINGS_INSIGHT_MODULES);
    } catch (err: unknown) {
      const isInternalError = err instanceof Error && err.message === "internal-error";
      if (!isInternalError) throw err;

      // Retry with a reduced module set that still includes core earnings payload.
      try {
        raw = await fetchFromYahoo(key, ["price", "summaryProfile", "calendarEvents", "earnings"]);
      } catch {
        raw = await fetchFromYahoo(key, ["price", "summaryProfile", "calendarEvents"]);
      }
    }

    const asAny = raw as unknown as Record<string, unknown>;
    const website = raw.summaryProfile?.website ?? null;
    const cleanWebsite =
      typeof website === "string" && website.length > 0
        ? website.startsWith("http")
          ? website
          : `https://${website}`
        : null;

    const trendRows = ((asAny.earningsTrend as Record<string, unknown> | undefined)?.trend ?? []) as unknown[];
    const trendCurrent = Array.isArray(trendRows)
      ? (trendRows.find((entry) => {
          const period = (entry as Record<string, unknown>).period;
          return typeof period === "string" && (period.toLowerCase().includes("0q") || period.toLowerCase().includes("current"));
        }) as Record<string, unknown> | undefined)
      : undefined;

    const estEpsFromTrend = trendCurrent
      ? numFromUnknown((trendCurrent.earningsEstimate as Record<string, unknown> | undefined)?.avg)
      : null;
    const estRevenueFromTrend = trendCurrent
      ? numFromUnknown((trendCurrent.revenueEstimate as Record<string, unknown> | undefined)?.avg)
      : null;

    const calendarEarnings = (asAny.calendarEvents as Record<string, unknown> | undefined)?.earnings as
      | Record<string, unknown>
      | undefined;
    const estEpsFromCalendar = numFromUnknown(calendarEarnings?.earningsAverage);
    const estRevenueFromCalendar = numFromUnknown(calendarEarnings?.revenueAverage);

    const earningsChart =
      (asAny.earnings as Record<string, unknown> | undefined)?.earningsChart as
        | Record<string, unknown>
        | undefined;
    const estEpsFromEarningsChart = numFromUnknown(earningsChart?.currentQuarterEstimate);

    const yahooHistory =
      ((asAny.earningsHistory as Record<string, unknown> | undefined)?.history ?? []) as Array<
        Record<string, unknown>
      >;
    const parsedYahooHistory = yahooHistory
      .map((row) => parseYahooHistoryRow(row))
      .filter((value): value is EarningsHistoryPoint => value !== null);
    const parsedEarningsChartRows = parseEarningsChartQuarterRows(asAny.earnings);
    const parsedTrendRows = parseTrendQuarterRows(trendRows);
    const parsedRevenueRows = parseFinancialsChartQuarterRows(asAny.earnings);

    const mergedHistory: EarningsHistoryPoint[] = mergeEarningsHistoryRows(
      parsedEarningsChartRows,
      parsedYahooHistory,
      parsedTrendRows,
      parsedRevenueRows
    );
    const mergedEstEps: number | null =
      estEpsFromEarningsChart ?? estEpsFromCalendar ?? estEpsFromTrend;
    const source: EarningsInsight["source"] =
      mergedHistory.length > 0 || mergedEstEps != null || estRevenueFromTrend != null
        ? "yahoo"
        : "none";

    const insight: EarningsInsight = {
      ticker: key,
      company_name: raw.price?.longName ?? raw.price?.shortName ?? key,
      next_earnings_date: parseNextEarningsDate(raw),
      earnings_timing: parseEarningsTimingFromSummary(),
      est_eps: mergedEstEps,
      est_revenue: estRevenueFromCalendar ?? estRevenueFromTrend,
      history: mergedHistory,
      investor_relations_url: cleanWebsite,
      webcast_url: cleanWebsite,
      source,
    };

    await setCachedData(key, cacheNamespace, insight as unknown as Record<string, unknown>);
    return insight;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[Yahoo] Failed to fetch earnings insight for ${key}: ${message}`);

    return empty;
  }
}

export async function getBatchEarningsInsights(
  tickers: string[]
): Promise<Record<string, EarningsInsight>> {
  const normalized = Array.from(new Set(tickers.map((ticker) => ticker.toUpperCase()).filter(Boolean)));
  if (normalized.length === 0) return {};

  const entries = await Promise.all(
    normalized.map(async (ticker) => {
      const insight = await getEarningsInsight(ticker);
      return [ticker, insight] as const;
    })
  );

  return Object.fromEntries(entries);
}

type PerformanceWindow = "1D" | "1W" | "1M" | "YTD" | "1Y" | "ALL";
type DailyHistoryWindow = "1W" | "1M" | "YTD" | "1Y" | "ALL";

function normalizePct(raw: number): number {
  if (!Number.isFinite(raw)) return 0;
  return Math.abs(raw) > 1 ? raw / 100 : raw;
}

function computeIntradayPercentFromQuoteRow(row: Record<string, unknown>): number {
  const marketPrice = (row.regularMarketPrice as number) ?? 0;
  const dayChange = (row.regularMarketChange as number) ?? 0;
  const previousClose =
    (row.regularMarketPreviousClose as number) ??
    (marketPrice !== 0 ? marketPrice - dayChange : 0);

  if (previousClose > 0 && Number.isFinite(dayChange)) {
    return dayChange / previousClose;
  }

  return normalizePct((row.regularMarketChangePercent as number) ?? 0);
}

function getWindowStartDate(window: PerformanceWindow): string {
  const now = new Date();

  if (window === "YTD") {
    return `${now.getFullYear()}-01-01`;
  }

  if (window === "1Y") {
    const start = new Date(now);
    start.setFullYear(start.getFullYear() - 1);
    return start.toISOString().slice(0, 10);
  }

  if (window === "ALL") {
    const start = new Date(now);
    start.setFullYear(start.getFullYear() - 10);
    return start.toISOString().slice(0, 10);
  }

  const days = window === "1W" ? 8 : 35;
  const start = new Date(now);
  start.setDate(start.getDate() - days);
  return start.toISOString().slice(0, 10);
}

async function getTickerWindowPerformance(
  ticker: string,
  window: PerformanceWindow
): Promise<number> {
  const key = ticker.toUpperCase();
  const cacheKey = `${key}-${window}`;

  const cached = await getCachedData<{ pct: number }>(
    cacheKey,
    "performance",
    TTL.PERFORMANCE
  );
  if (cached && typeof cached.pct === "number") {
    return cached.pct;
  }

  let pct = 0;

  try {
    if (window === "1D") {
      const raw: unknown = await yahooFinance.quote(key);
      const row = (raw ?? {}) as Record<string, unknown>;
      pct = computeIntradayPercentFromQuoteRow(row);
    } else {
      const rows = await withSuppressedYahooWarnings(async () =>
        fetchPriceRows(key, {
          period1: getWindowStartDate(window),
          period2: new Date().toISOString().slice(0, 10),
          interval: "1d",
        })
      );

      const closes: number[] = Array.isArray(rows)
        ? rows
            .map((row) => (row?.close as number) ?? 0)
            .filter((value) => Number.isFinite(value) && value > 0)
        : [];

      if (closes.length >= 2) {
        const start = closes[0];
        const end = closes[closes.length - 1];
        pct = start > 0 ? (end - start) / start : 0;
      }
    }
  } catch (error) {
    console.error(`[Yahoo] Performance failed for ${key} (${window}):`, error);
    pct = 0;
  }

  await setCachedData(
    cacheKey,
    "performance",
    { pct } as unknown as Record<string, unknown>
  );

  return pct;
}

/**
 * Yahoo's spark endpoint returns daily closes for up to 20 symbols per call.
 * One ticker per chart call cost ~40 s for the whole universe; this answers
 * it in a few seconds, which is what lets the Opportunity Radar rank every
 * stock instead of only the largest 120.
 *
 * The figure is the same one getTickerWindowPerformance computes: from the
 * first close on or after the window's start date to the latest close. The
 * range only has to be wide enough to contain that start.
 */
const SPARK_RANGE: Partial<Record<PerformanceWindow, string>> = {
  "1W": "1mo",
  "1M": "3mo",
  YTD: "ytd",
  "1Y": "2y",
};
const SPARK_BATCH = 20;
const SPARK_CONCURRENCY = 4;
const sparkMemo = new Map<string, { pct: number; at: number }>();

async function getSparkPeriodPerformance(
  symbols: string[],
  window: PerformanceWindow
): Promise<Record<string, number>> {
  const range = SPARK_RANGE[window];
  if (!range) return {};

  const result: Record<string, number> = {};
  const now = Date.now();
  const pending: string[] = [];
  for (const symbol of symbols) {
    const hit = sparkMemo.get(`${window}:${symbol}`);
    if (hit && now - hit.at < TTL.PERFORMANCE) result[symbol] = hit.pct;
    else pending.push(symbol);
  }

  const startDate = getWindowStartDate(window);
  const batches: string[][] = [];
  for (let i = 0; i < pending.length; i += SPARK_BATCH) batches.push(pending.slice(i, i + SPARK_BATCH));

  const fetchBatch = async (batch: string[]) => {
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/spark?symbols=${batch
        .map(encodeURIComponent)
        .join(",")}&range=${range}&interval=1d`;
      const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, cache: "no-store" });
      if (!res.ok) return;
      const body = (await res.json()) as Record<string, { timestamp?: number[]; close?: Array<number | null> }>;
      for (const symbol of batch) {
        const series = body?.[symbol];
        const stamps = series?.timestamp ?? [];
        const closes = series?.close ?? [];
        const points = stamps
          .map((t, i) => ({ t: t * 1000, c: closes[i] }))
          .filter((p): p is { t: number; c: number } => typeof p.c === "number" && Number.isFinite(p.c) && p.c > 0);
        // Bars are stamped at the US open, so the UTC date is the trading day.
        const inWindow = points.filter((p) => new Date(p.t).toISOString().slice(0, 10) >= startDate);
        if (inWindow.length < 2) continue;
        const start = inWindow[0].c;
        const end = inWindow[inWindow.length - 1].c;
        const pct = (end - start) / start;
        result[symbol] = pct;
        sparkMemo.set(`${window}:${symbol}`, { pct, at: now });
      }
    } catch (error) {
      console.error(`[Yahoo] Spark ${window} failed for ${batch.length} symbols:`, error);
    }
  };

  for (let i = 0; i < batches.length; i += SPARK_CONCURRENCY) {
    await Promise.all(batches.slice(i, i + SPARK_CONCURRENCY).map(fetchBatch));
  }
  return result;
}

export async function getBatchPeriodPerformance(
  tickers: string[],
  window: PerformanceWindow
): Promise<Record<string, number>> {
  const symbols = Array.from(
    new Set(tickers.map((ticker) => ticker.trim().toUpperCase()).filter(Boolean))
  );

  if (symbols.length === 0) return {};

  if (window === "1D") {
    try {
      const raw: unknown = await yahooFinance.quote(symbols);
      const rows: Record<string, unknown>[] = Array.isArray(raw) ? raw : [raw];

      return Object.fromEntries(
        symbols.map((symbol) => {
          const row = rows.find((item) => item?.symbol === symbol) ?? {};
          const pct = computeIntradayPercentFromQuoteRow(row);
          return [symbol, pct];
        })
      );
    } catch (error) {
      console.error(`[Yahoo] Batch 1D performance failed:`, error);
      return Object.fromEntries(symbols.map((symbol) => [symbol, 0]));
    }
  }

  const result: Record<string, number> = await getSparkPeriodPerformance(symbols, window);

  // Whatever the batch endpoint could not answer goes one ticker at a time.
  const missing = symbols.filter((symbol) => !(symbol in result));
  const CHUNK_SIZE = 8;

  for (let i = 0; i < missing.length; i += CHUNK_SIZE) {
    const chunk = missing.slice(i, i + CHUNK_SIZE);
    const values = await Promise.all(
      chunk.map(async (symbol) => [symbol, await getTickerWindowPerformance(symbol, window)] as const)
    );

    for (const [symbol, pct] of values) {
      result[symbol] = pct;
    }
  }

  return result;
}

async function getTickerDailyHistory(
  ticker: string,
  window: DailyHistoryWindow
): Promise<Array<{ date: string; close: number }>> {
  const key = ticker.toUpperCase();
  const cacheKey = `${key}-${window}`;

  const cached = await getCachedData<{ points: Array<{ date: string; close: number }> }>(
    cacheKey,
    "daily-history",
    TTL.PERFORMANCE
  );
  if (cached && Array.isArray(cached.points) && cached.points.length > 1) {
    return cached.points;
  }

  try {
    const rowsUnknown = await withSuppressedYahooWarnings(async () =>
      fetchPriceRows(key, {
        period1: getWindowStartDate(window),
        period2: new Date().toISOString().slice(0, 10),
        interval: "1d",
      })
    );
    const rows: Array<Record<string, unknown>> = Array.isArray(rowsUnknown)
      ? (rowsUnknown as Array<Record<string, unknown>>)
      : [];

    const points = rows
      .map((row) => {
        const rawDate = row?.date;
        const parsedDate =
          rawDate instanceof Date
            ? rawDate
            : typeof rawDate === "string" || typeof rawDate === "number"
              ? new Date(rawDate)
              : null;
        if (!parsedDate) return { date: "", close: 0 };
        const date = Number.isNaN(parsedDate.getTime()) ? "" : parsedDate.toISOString().slice(0, 10);
        const close = (row?.close as number) ?? 0;
        return { date, close };
      })
      .filter((row) => Number.isFinite(row.close) && row.close > 0 && row.date.length > 0)
      .sort((a, b) => a.date.localeCompare(b.date));

    if (points.length > 1) {
      await setCachedData(
        cacheKey,
        "daily-history",
        { points } as unknown as Record<string, unknown>
      );
    }

    return points;
  } catch (error) {
    console.error(`[Yahoo] Daily history failed for ${key} (${window}):`, error);
    return [];
  }
}

/** A listing's daily closes and the currency they are in, as Yahoo writes it (GBp is pence). */
export interface ClosesSince {
  currency: string | null;
  closes: Array<{ date: string; close: number }>;
}

/**
 * Daily closes from a date on, today's unfinished session left out. Null when
 * Yahoo could not be asked or does not know the symbol. `from` is part of the
 * cache key, so callers should round it.
 */
export async function getClosesSince(symbol: string, from: string): Promise<ClosesSince | null> {
  const key = symbol.toUpperCase();
  const cacheKey = `closes-since-${from}`;
  const cached = await getCachedData<ClosesSince>(key, cacheKey, TTL.PERFORMANCE);
  if (cached && Array.isArray(cached.closes) && cached.closes.length > 0) return cached;

  const today = new Date().toISOString().slice(0, 10);
  const ask = () => withSuppressedYahooWarnings(() => yahooChartClient.chart(key, { period1: from, period2: today, interval: "1d" }));
  try {
    const raw = (await ask().catch(ask)) as { meta?: { currency?: unknown }; quotes?: Array<{ date?: unknown; close?: unknown }> };
    const byDate = new Map<string, number>();
    for (const { date, close } of raw.quotes ?? []) {
      const at = date instanceof Date ? date : new Date(String(date));
      if (typeof close === "number" && Number.isFinite(close) && close > 0 && !Number.isNaN(at.getTime())) {
        byDate.set(at.toISOString().slice(0, 10), close);
      }
    }
    byDate.delete(today);
    const result: ClosesSince = {
      currency: typeof raw.meta?.currency === "string" ? raw.meta.currency : null,
      closes: [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([date, close]) => ({ date, close })),
    };
    if (result.closes.length > 0) await setCachedData(key, cacheKey, result);
    return result;
  } catch (error) {
    console.error(`[Yahoo] Closes since ${from} failed for ${key}:`, error);
    return null;
  }
}

/**
 * The last quarters reported, under the company's own fiscal names ("2Q2027"),
 * which Yahoo gives for the last four. Throws when Yahoo could not be asked.
 */
export async function getReportedQuarters(ticker: string): Promise<ReportedQuarter[]> {
  const key = ticker.toUpperCase();
  const cached = await getCachedData<{ quarters: ReportedQuarter[] }>(key, "reported-quarters-v1", TTL.EARNINGS_INSIGHT);
  if (cached && Array.isArray(cached.quarters) && cached.quarters.length > 0) return cached.quarters;

  const raw = (await fetchFromYahoo(key, ["earnings"])) as unknown as {
    earnings?: { earningsChart?: { quarterly?: Array<{ fiscalQuarter?: unknown; periodEndDate?: unknown; reportedDate?: unknown }> } };
  };
  // Midnight UTC is a bare day; any other hour is a moment in New York.
  const day = (seconds: unknown) =>
    typeof seconds === "number"
      ? new Date(seconds * 1000).toLocaleDateString("en-CA", { timeZone: seconds % 86_400 === 0 ? "UTC" : "America/New_York" })
      : null;
  const quarters = (raw.earnings?.earningsChart?.quarterly ?? []).flatMap((row) => {
    const ended = day(row.periodEndDate);
    return typeof row.fiscalQuarter === "string" && ended
      ? [{ fiscal: row.fiscalQuarter, ended, reported: day(row.reportedDate) }]
      : [];
  });
  if (quarters.length > 0) await setCachedData(key, "reported-quarters-v1", { quarters });
  return quarters;
}

/** The listings Yahoo has for an ISIN, best first. Null when it could not be asked. */
export async function searchIsin(isin: string): Promise<Array<{ symbol: string; name: string }> | null> {
  const cached = await getCachedData<{ listings: Array<{ symbol: string; name: string }> }>(isin, "isin-listings", TTL.PROFILE);
  if (cached && Array.isArray(cached.listings)) return cached.listings;
  try {
    const raw = (await withSuppressedYahooWarnings(() => yahooFinance.search(isin, { quotesCount: 6, newsCount: 0 }))) as {
      quotes?: Array<{ symbol?: unknown; longname?: unknown; shortname?: unknown }>;
    };
    const listings = (raw.quotes ?? []).flatMap((q) =>
      // Stuttgart lists many companies under the ISIN itself, thinly traded.
      typeof q.symbol === "string" && !q.symbol.startsWith(isin)
        ? [{ symbol: q.symbol, name: String(q.longname ?? q.shortname ?? q.symbol) }]
        : []
    );
    if (listings.length > 0) await setCachedData(isin, "isin-listings", { listings });
    return listings;
  } catch (error) {
    console.error(`[Yahoo] ISIN search failed for ${isin}:`, error);
    return null;
  }
}

export async function getBatchDailyHistory(
  tickers: string[],
  window: DailyHistoryWindow
): Promise<Record<string, Array<{ date: string; close: number }>>> {
  const symbols = Array.from(
    new Set(tickers.map((ticker) => ticker.trim().toUpperCase()).filter(Boolean))
  );

  if (symbols.length === 0) return {};

  const CHUNK_SIZE = 6;
  const result: Record<string, Array<{ date: string; close: number }>> = {};

  for (let i = 0; i < symbols.length; i += CHUNK_SIZE) {
    const chunk = symbols.slice(i, i + CHUNK_SIZE);
    const values = await Promise.all(
      chunk.map(async (symbol) => [symbol, await getTickerDailyHistory(symbol, window)] as const)
    );

    for (const [symbol, points] of values) {
      result[symbol] = points;
    }
  }

  return result;
}

async function getTickerIntradayTrend(ticker: string): Promise<number[]> {
  const key = ticker.toUpperCase();
  const cacheKey = `${key}-intraday-trend`;

  const cached = await getCachedData<{ points: number[] }>(
    cacheKey,
    "trend",
    TTL.INTRADAY_TREND
  );
  if (cached && Array.isArray(cached.points) && cached.points.length > 1) {
    return cached.points;
  }

  try {
    const now = new Date();
    const start = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const rows = await withSuppressedYahooWarnings(async () =>
      fetchPriceRows(key, {
        period1: start.toISOString().slice(0, 10),
        period2: now.toISOString().slice(0, 10),
        interval: "5m",
      })
    );

    const points: number[] = Array.isArray(rows)
      ? rows
          .map((row) => (row?.close as number) ?? 0)
          .filter((value) => Number.isFinite(value) && value > 0)
      : [];

    if (points.length > 1) {
      await setCachedData(
        cacheKey,
        "trend",
        { points } as unknown as Record<string, unknown>
      );
      return points;
    }
  } catch (error) {
    console.error(`[Yahoo] Intraday trend failed for ${key}:`, error);
  }

  return [];
}

export async function getBatchIntradayTrend(
  tickers: string[]
): Promise<Record<string, number[]>> {
  const symbols = Array.from(
    new Set(tickers.map((ticker) => ticker.trim().toUpperCase()).filter(Boolean))
  );

  if (symbols.length === 0) return {};

  const CHUNK_SIZE = 8;
  const result: Record<string, number[]> = {};

  for (let i = 0; i < symbols.length; i += CHUNK_SIZE) {
    const chunk = symbols.slice(i, i + CHUNK_SIZE);
    const values = await Promise.all(
      chunk.map(async (symbol) => [symbol, await getTickerIntradayTrend(symbol)] as const)
    );

    for (const [symbol, points] of values) {
      result[symbol] = points;
    }
  }

  return result;
}

async function getTickerBuybackStrength(ticker: string): Promise<number> {
  const key = ticker.toUpperCase();
  // v3: v2 holds zeros written when Yahoo stopped sending the diluted count.
  const cacheKey = `${key}-buyback-strength-v3`;

  const cached = await getCachedData<{ pct: number }>(
    cacheKey,
    "buyback",
    TTL.BUYBACK
  );
  if (cached && typeof cached.pct === "number") {
    return cached.pct;
  }

  const pct = buybackFraction(await fetchTimeSeriesModule(key, "all", "annual"));
  // No counts is not "no buybacks": shown as none, but asked again next time.
  if (pct === null) return 0;

  await setCachedData(
    cacheKey,
    "buyback",
    { pct } as unknown as Record<string, unknown>
  );

  return pct;
}

// ─────────────────────────────────────────────────────────
// Beta 5Y Monthly — Cov/Var computation
// ─────────────────────────────────────────────────────────

function extractMonthlyPrices(
  rows: unknown[]
): Array<{ ym: string; close: number }> {
  return (rows as Array<Record<string, unknown>>)
    .map((row) => {
      const rawDate = row.date;
      const parsedDate =
        rawDate instanceof Date
          ? rawDate
          : typeof rawDate === "string" || typeof rawDate === "number"
            ? new Date(rawDate)
            : null;
      if (!parsedDate || Number.isNaN(parsedDate.getTime())) return null;
      const close = ((row.adjClose ?? row.close) as number | undefined);
      if (typeof close !== "number" || !Number.isFinite(close) || close <= 0) return null;
      const ym = `${parsedDate.getUTCFullYear()}-${String(parsedDate.getUTCMonth() + 1).padStart(2, "0")}`;
      return { ym, close };
    })
    .filter((r): r is { ym: string; close: number } => r !== null)
    .sort((a, b) => a.ym.localeCompare(b.ym));
}

/** Fetch and cache S&P 500 monthly prices — shared baseline for all beta calculations. */
async function getSpx5YMonthlyPrices(): Promise<Array<{ ym: string; close: number }>> {
  const cached = await getCachedData<{ prices: Array<{ ym: string; close: number }> }>(
    "^GSPC",
    "spx-monthly-prices",
    24 * 60 * 60 * 1000
  );
  if (cached && Array.isArray(cached.prices) && cached.prices.length > 40) return cached.prices;

  const now = new Date();
  const period1 = new Date(now);
  period1.setMonth(period1.getMonth() - 63); // 63 months → 60 return pairs + buffer

  const rowsUnknown = await withSuppressedYahooWarnings(() =>
    fetchPriceRows("^GSPC", {
      period1: period1.toISOString().slice(0, 10),
      period2: now.toISOString().slice(0, 10),
      interval: "1mo",
    })
  ).catch(() => null);

  if (!Array.isArray(rowsUnknown)) return [];
  const prices = extractMonthlyPrices(rowsUnknown as unknown[]);
  if (prices.length > 40) {
    await setCachedData(
      "^GSPC",
      "spx-monthly-prices",
      { prices } as unknown as Record<string, unknown>
    );
  }
  return prices;
}

/**
 * Compute 5-Year Monthly Beta vs S&P 500 (^GSPC).
 *
 * Formula:  Beta = Cov(stock_returns, sp500_returns) / Var(sp500_returns)
 * Window:   Last 60 aligned monthly arithmetic returns.
 * Source:   Adjusted monthly closes from yahoo-finance2 historical().
 *
 * Matches the standard institutional convention (Bloomberg, FactSet) and
 * what Yahoo Finance displays as "Beta (5Y Monthly)" on stock pages.
 */
async function computeBeta5YMonthly(
  ticker: string,
  spxPrices: Array<{ ym: string; close: number }>
): Promise<number | null> {
  const key = ticker.toUpperCase();

  if (spxPrices.length < 13) return null;

  const now = new Date();
  const period1 = new Date(now);
  period1.setMonth(period1.getMonth() - 63);

  const rowsUnknown = await withSuppressedYahooWarnings(() =>
    fetchPriceRows(key, {
      period1: period1.toISOString().slice(0, 10),
      period2: now.toISOString().slice(0, 10),
      interval: "1mo",
    })
  ).catch(() => null);

  if (!Array.isArray(rowsUnknown)) return null;
  const stockPrices = extractMonthlyPrices(rowsUnknown as unknown[]);
  if (stockPrices.length < 13) return null;

  // Build S&P 500 lookup keyed by year-month
  const spxMap = new Map(spxPrices.map((r) => [r.ym, r.close]));

  // Compute aligned monthly arithmetic returns: (p_t - p_{t-1}) / p_{t-1}
  const stockReturns: number[] = [];
  const spxReturns: number[] = [];

  for (let i = 1; i < stockPrices.length; i++) {
    const prevYm = stockPrices[i - 1].ym;
    const currYm = stockPrices[i].ym;
    const spxPrev = spxMap.get(prevYm);
    const spxCurr = spxMap.get(currYm);
    if (spxPrev == null || spxCurr == null) continue;

    const stockRet = (stockPrices[i].close - stockPrices[i - 1].close) / stockPrices[i - 1].close;
    const spxRet   = (spxCurr - spxPrev) / spxPrev;

    if (Number.isFinite(stockRet) && Number.isFinite(spxRet)) {
      stockReturns.push(stockRet);
      spxReturns.push(spxRet);
    }
  }

  // Use the most recent 60 aligned pairs
  const n = Math.min(60, stockReturns.length);
  if (n < 24) return null; // require at least 2 years of data

  const sRets = stockReturns.slice(-n);
  const mRets = spxReturns.slice(-n);

  const mean = (arr: number[]) => arr.reduce((s, v) => s + v, 0) / arr.length;
  const meanS = mean(sRets);
  const meanM = mean(mRets);

  let cov = 0;
  let varM = 0;
  for (let i = 0; i < n; i++) {
    const ds = sRets[i] - meanS;
    const dm = mRets[i] - meanM;
    cov += ds * dm;
    varM += dm * dm;
  }
  cov /= n - 1;
  varM /= n - 1;

  if (varM <= 0 || !Number.isFinite(cov) || !Number.isFinite(varM)) return null;

  const beta = cov / varM;
  // Sanity-check: reject extreme outliers (beta outside [-5, 10] is data error)
  return Number.isFinite(beta) && beta > -5 && beta < 10 ? +beta.toFixed(2) : null;
}

/**
 * Fetch (or compute + cache) the 5-Year Monthly Beta for a single ticker.
 * Cache key: "beta-5y-monthly", TTL: 30 days.
 */
export async function getBeta5YMonthly(
  ticker: string,
  spxPrices?: Array<{ ym: string; close: number }>
): Promise<number | null> {
  const key = ticker.toUpperCase();

  const cached = await getCachedData<{ beta: number }>(
    key,
    "beta-5y-monthly",
    30 * 24 * 60 * 60 * 1000
  );
  if (cached && typeof cached.beta === "number" && Number.isFinite(cached.beta)) {
    return cached.beta;
  }

  const spx = spxPrices ?? (await getSpx5YMonthlyPrices());
  const beta = await computeBeta5YMonthly(key, spx);

  if (beta !== null) {
    await setCachedData(
      key,
      "beta-5y-monthly",
      { beta } as unknown as Record<string, unknown>
    );
  }

  return beta;
}

/**
 * Batch-compute 5Y Monthly Beta for multiple tickers.
 * Fetches S&P 500 prices once and reuses across all tickers.
 * Processes in chunks of 5 to respect Yahoo rate limits (each ticker = 1 API call).
 */
export async function getBatchBeta5YMonthly(
  tickers: string[]
): Promise<Record<string, number | null>> {
  const symbols = Array.from(
    new Set(tickers.map((t) => t.trim().toUpperCase()).filter(Boolean))
  );
  if (symbols.length === 0) return {};

  // Fetch S&P 500 prices once — shared across all beta computations
  const spxPrices = await getSpx5YMonthlyPrices();

  const CHUNK_SIZE = 5;
  const result: Record<string, number | null> = {};

  for (let i = 0; i < symbols.length; i += CHUNK_SIZE) {
    const chunk = symbols.slice(i, i + CHUNK_SIZE);
    const values = await Promise.all(
      chunk.map(async (s) => [s, await getBeta5YMonthly(s, spxPrices)] as const)
    );
    for (const [s, beta] of values) {
      result[s] = beta;
    }
  }

  return result;
}

export async function getBatchBuybackStrength(
  tickers: string[]
): Promise<Record<string, number>> {
  const symbols = Array.from(
    new Set(tickers.map((ticker) => ticker.trim().toUpperCase()).filter(Boolean))
  );
  if (symbols.length === 0) return {};

  // Twelve in flight: the Radar now asks for the whole universe, and six at a
  // time made a cold load take over a minute.
  const CHUNK_SIZE = 12;
  const result: Record<string, number> = {};

  for (let i = 0; i < symbols.length; i += CHUNK_SIZE) {
    const chunk = symbols.slice(i, i + CHUNK_SIZE);
    const values = await Promise.all(
      chunk.map(async (symbol) => [symbol, await getTickerBuybackStrength(symbol)] as const)
    );

    for (const [symbol, pct] of values) {
      result[symbol] = pct;
    }
  }

  return result;
}

// ─────────────────────────────────────────────────────────
// Share basis and consensus (Chart Builder: P/E on one basis, forward EPS)
// ─────────────────────────────────────────────────────────

export interface YahooSplit {
  /** ISO date the split took effect. */
  date: string;
  /** New shares per old share: 25 for 25-for-1, 1/6 for a 1-for-6 reverse split. */
  ratio: number;
}

export interface YahooShareBasis {
  splits: YahooSplit[];
  /** Shares outstanding today (market cap over price); null when unknown. */
  sharesNow: number | null;
  /** When this was read, ISO — also what keeps a company with no splits cacheable. */
  checkedAt: string;
}

const SHARE_BASIS_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Every split on record and today's share count. Yahoo's closes are
 * adjusted for these splits, so they define the basis every per-share
 * figure on a chart has to be on. One chart() call with split events
 * (quarterly bars keep the response small) and the cached quote.
 */
export async function getShareBasis(ticker: string): Promise<YahooShareBasis | null> {
  const key = ticker.toUpperCase();
  const cached = await getCachedData<YahooShareBasis>(key, "share-basis-v1", SHARE_BASIS_TTL_MS);
  if (cached && Array.isArray(cached.splits)) return cached;

  try {
    const response = (await withSuppressedYahooWarnings(async () =>
      (yahooFinance as unknown as {
        chart: (s: string, o: Record<string, unknown>) => Promise<{ events?: { splits?: unknown } }>;
      }).chart(key, { period1: "1970-01-01", period2: new Date().toISOString().slice(0, 10), interval: "3mo", events: "split" })
    )) as { events?: { splits?: unknown } };
    const raw = response?.events?.splits;
    const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? Object.values(raw) : [];
    const splits: YahooSplit[] = (list as Array<Record<string, unknown>>)
      .map((s) => {
        const numerator = Number(s.numerator);
        const denominator = Number(s.denominator);
        const when = s.date instanceof Date ? s.date : new Date(String(s.date));
        if (!(numerator > 0) || !(denominator > 0) || Number.isNaN(when.getTime())) return null;
        return { date: when.toISOString().slice(0, 10), ratio: numerator / denominator };
      })
      .filter((s): s is YahooSplit => s !== null && s.ratio !== 1)
      .sort((a, b) => a.date.localeCompare(b.date));

    const quote = await getPrice(key).catch(() => null);
    const sharesNow = quote && quote.price > 0 && quote.market_cap > 0 ? quote.market_cap / quote.price : null;

    const basis: YahooShareBasis = { splits, sharesNow, checkedAt: new Date().toISOString() };
    await setCachedData(key, "share-basis-v1", basis as unknown as Record<string, unknown>);
    return basis;
  } catch (error) {
    console.error(`[Yahoo] Share basis failed for ${key}:`, error);
    return null;
  }
}

export interface YahooEpsTrend {
  /** When the consensus was read, ISO day. */
  asOf: string;
  /** Last quarter reported, ISO; null when unknown. */
  lastReported: string | null;
  quarters: Array<{ end: string; eps: number }>;
  years: Array<{ end: string; eps: number }>;
}

const EPS_TREND_TTL_MS = 12 * 60 * 60 * 1000;

/** Uncached read of today's EPS consensus: current and next fiscal quarter and year. */
export async function fetchEpsTrend(ticker: string): Promise<YahooEpsTrend | null> {
  const key = ticker.toUpperCase();
  const raw = (await fetchFromYahoo(key, ["earningsTrend", "defaultKeyStatistics"])) as unknown as {
    earningsTrend?: { trend?: Array<{ period?: string; endDate?: Date | string | null; earningsEstimate?: { avg?: number | null } }> };
    defaultKeyStatistics?: { mostRecentQuarter?: Date | string | null };
  };
  const iso = (d: Date | string | null | undefined) => {
    if (!d) return null;
    const t = d instanceof Date ? d : new Date(d);
    return Number.isNaN(t.getTime()) ? null : t.toISOString().slice(0, 10);
  };
  const quarters: YahooEpsTrend["quarters"] = [];
  const years: YahooEpsTrend["years"] = [];
  for (const t of raw?.earningsTrend?.trend ?? []) {
    const end = iso(t.endDate);
    const eps = t.earningsEstimate?.avg;
    if (!end || typeof eps !== "number" || !Number.isFinite(eps)) continue;
    if (t.period === "0q" || t.period === "+1q") quarters.push({ end, eps });
    else if (t.period === "0y" || t.period === "+1y") years.push({ end, eps });
  }
  if (years.length === 0 && quarters.length === 0) return null;
  return { asOf: new Date().toISOString().slice(0, 10), lastReported: iso(raw?.defaultKeyStatistics?.mostRecentQuarter), quarters, years };
}

/** Today's EPS consensus, cached for half a day. */
export async function getEpsTrend(ticker: string): Promise<YahooEpsTrend | null> {
  const key = ticker.toUpperCase();
  const cached = await getCachedData<YahooEpsTrend>(key, "eps-trend-v1", EPS_TREND_TTL_MS);
  if (cached && Array.isArray(cached.years)) return cached;
  try {
    const trend = await withSuppressedYahooWarnings(() => fetchEpsTrend(key));
    if (trend) await setCachedData(key, "eps-trend-v1", trend as unknown as Record<string, unknown>);
    return trend;
  } catch (error) {
    console.error(`[Yahoo] EPS trend failed for ${key}:`, error);
    return null;
  }
}

/**
 * Reads a ticker's quoteSummary (price, summaryDetail, keyStatistics,
 * financialData, calendarEvents) and stores it under the "quote" cache key,
 * the same entry `getPrice` reads. For the screener's warm-up cron: margins,
 * returns, leverage and analyst targets live only in this entry.
 */
export async function refreshQuoteCache(ticker: string): Promise<boolean> {
  const key = ticker.toUpperCase();
  // assetProfile rides along for the sector: the tickers table has none for
  // almost half the universe, and the screener's sector filter needs one.
  const raw = await withSuppressedYahooWarnings(() => fetchFromYahoo(key, [...QUOTE_MODULES, "assetProfile"]));
  if (!raw) return false;
  await setCachedData(key, "quote", raw as unknown as Record<string, unknown>);
  return true;
}

const FX_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * Units of `to` per unit of `from` (GBP→USD: about 1.3), from Yahoo's
 * currency pair quote, cached for six hours. Null when Yahoo has no pair.
 */
export async function getFxRate(from: string, to: string): Promise<number | null> {
  const a = from.trim().toUpperCase();
  const b = to.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(a) || !/^[A-Z]{3}$/.test(b)) return null;
  if (a === b) return 1;
  const key = `FX-${a}${b}`;
  const cached = await getCachedData<{ rate: number }>(key, "fx-rate", FX_TTL_MS);
  if (cached && Number.isFinite(cached.rate) && cached.rate > 0) return cached.rate;
  try {
    const raw = (await withSuppressedYahooWarnings(() => yahooFinance.quote(`${a}${b}=X`))) as { regularMarketPrice?: number } | undefined;
    const rate = raw?.regularMarketPrice;
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) return null;
    await setCachedData(key, "fx-rate", { rate });
    return rate;
  } catch (error) {
    console.error(`[Yahoo] FX ${a}/${b} failed:`, error);
    return null;
  }
}

// ─────────────────────────────────────────────────────────
// News (Insights: the headlines behind the day's moves)
// ─────────────────────────────────────────────────────────

interface CachedNews {
  fetchedAt: string;
  items: NewsItem[];
}

/**
 * Recent headlines Yahoo tags with a symbol (a ticker or an index). Cached
 * per symbol for 15 minutes, served stale while it refreshes, so the row
 * costs about one search per symbol per quarter hour whoever is reading.
 * Only headline, publisher, time and link are kept; never the article.
 */
export async function getSymbolNews(symbol: string): Promise<NewsItem[]> {
  const key = symbol.toUpperCase();
  const cached = await resolveWithSWR<CachedNews>({
    ticker: key,
    cacheKey: "news-v1",
    ttlMs: TTL.NEWS,
    staleWhileRevalidateMs: TTL.NEWS,
    // An empty list is an answer (no news today), worth caching too.
    isUsable: (value): value is CachedNews => value != null && Array.isArray(value.items),
    fetchFresh: async () => {
      const raw = (await withSuppressedYahooWarnings(() =>
        yahooFinance.search(key, { newsCount: 8, quotesCount: 0 })
      )) as { news?: Array<Record<string, unknown>> };
      const items = (raw.news ?? []).flatMap<NewsItem>((n) => {
        const title = typeof n.title === "string" ? n.title.trim() : "";
        const link = typeof n.link === "string" ? n.link : "";
        const when = n.providerPublishTime instanceof Date ? n.providerPublishTime : new Date(String(n.providerPublishTime));
        if (!title || !link.startsWith("https://") || Number.isNaN(when.getTime())) return [];
        return [{
          id: typeof n.uuid === "string" ? n.uuid : link,
          title,
          publisher: typeof n.publisher === "string" ? n.publisher : "",
          link,
          publishedAt: when.toISOString(),
          related: Array.isArray(n.relatedTickers) ? n.relatedTickers.filter((t): t is string => typeof t === "string") : [],
        }];
      });
      return { fetchedAt: new Date().toISOString(), items };
    },
    onRefreshError: (error) => console.error(`[Yahoo] News failed for ${key}:`, error),
  });
  return cached?.items ?? [];
}
