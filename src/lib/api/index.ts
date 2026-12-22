/**
 * Data Service — Unified API barrel.
 *
 * This module is the SINGLE ENTRY POINT for all data fetching.
 * It decides whether to use Yahoo Finance (real API) or mock data
 * based on the FEATURES.ENABLE_REAL_API flag.
 *
 * Consumer code (hooks, Server Components) should import from here,
 * never directly from yahoo.ts or mock-data/.
 *
 * Server-only: all functions return Promises and must be called
 * from Server Components, Server Actions, or API Route Handlers.
 */

import { FEATURES } from "@/lib/constants";
import type {
  StockProfile,
  StockQuote,
  MarketIndexQuote,
  EarningsInsight,
  StockLookup,
} from "@/types/stock";
import type { CompanyFinancials } from "@/types/financials";
import type { SearchEntry } from "@/lib/mock-data/search-index";

// Yahoo Finance (real API)
import * as yahoo from "./yahoo";

// Mock data (development fallback)
import * as mock from "@/lib/mock-data";

// Supabase tickers table
import {
  getAllTickers,
  getAllTickerSymbols,
  tickerRowsToProfiles,
  searchTickersFromDB,
} from "./tickers";
import {
  getEarningsDetailData,
  prewarmEarningsDetailCacheForTickers,
  type EarningsDetailData,
} from "./earnings-detail";
import {
  getTranscriptPeriods,
  getTranscriptDocument,
} from "./transcripts";
import { getCachedDataState } from "./cache";
import { repairAlphaFinancials } from "./alpha-repair";
import { withDefinedCashFlow } from "@/lib/dcf/free-cash-flow";
import { mapTimeSeriesFinancials } from "./mappers";

const MIN_MARKET_CAP = 10_000_000_000;

const MANDATORY_US_LARGE_CAP_SYMBOLS = [
  "MSFT",
  "NVDA",
  "AMZN",
  "GOOGL",
  "META",
  "BRK-B",
  "JPM",
  "XOM",
  "NKE",
  "WFC",
  "GS",
  "BAC",
  "V",
  "MA",
  "UNH",
  "HD",
  "COST",
  "PG",
  "JNJ",
  "CVX",
  "ABBV",
  "KO",
  "PEP",
] as const;

// ─────────────────────────────────────────────────────────
// Profile
// ─────────────────────────────────────────────────────────

export async function getStockProfile(
  ticker: string
): Promise<StockProfile | null> {
  if (FEATURES.ENABLE_REAL_API) {
    return yahoo.getProfile(ticker);
  }
  return mock.getStockProfile(ticker);
}

/** `getStockProfile`, telling a company that does not exist from a failed read. */
export async function lookupStockProfile(ticker: string): Promise<StockLookup<StockProfile>> {
  if (FEATURES.ENABLE_REAL_API) {
    return yahoo.lookupProfile(ticker);
  }
  const data = await mock.getStockProfile(ticker);
  return data ? { status: "found", data } : { status: "missing", data: null };
}

export async function getAllProfiles(): Promise<StockProfile[]> {
  if (FEATURES.ENABLE_REAL_API) {
    // Read from Supabase tickers table (seeded data with name + sector)
    const rows = await getAllTickers();
    if (rows.length > 0) {
      return tickerRowsToProfiles(rows);
    }
  }
  return mock.getAllProfiles();
}

// ─────────────────────────────────────────────────────────
// Quote / Price
// ─────────────────────────────────────────────────────────

export async function getStockQuote(
  ticker: string
): Promise<StockQuote | null> {
  if (FEATURES.ENABLE_REAL_API) {
    return yahoo.getPrice(ticker);
  }
  return mock.getStockQuote(ticker);
}

/** `getStockQuote`, telling a company that does not exist from a failed read. */
export async function lookupStockQuote(ticker: string): Promise<StockLookup<StockQuote>> {
  if (FEATURES.ENABLE_REAL_API) {
    return yahoo.lookupPrice(ticker);
  }
  const data = await mock.getStockQuote(ticker);
  return data ? { status: "found", data } : { status: "missing", data: null };
}

export async function getAllQuotes(): Promise<StockQuote[]> {
  if (FEATURES.ENABLE_REAL_API) {
    // Read ticker symbols from Supabase, then batch-fetch quotes from Yahoo
    const symbolsFromDb = await getAllTickerSymbols();
    const symbols = Array.from(
      new Set(
        [...symbolsFromDb, ...MANDATORY_US_LARGE_CAP_SYMBOLS].map((symbol) =>
          symbol.toUpperCase()
        )
      )
    );

    if (symbols.length > 0) {
      // Chunks of 50 stay under Yahoo's per-request cap, but awaiting them one
      // after another cost ~5s per chunk and that whole sum blocked the
      // earnings calendar before a single ticker could render. Four in flight
      // keeps the rate limiter happy and turns a linear wait into roughly one
      // round-trip for a universe this size.
      const BATCH_SIZE = 50;
      const CONCURRENCY = 4;
      const batches: string[][] = [];
      for (let i = 0; i < symbols.length; i += BATCH_SIZE) {
        batches.push(symbols.slice(i, i + BATCH_SIZE));
      }

      const allQuotes: StockQuote[] = [];
      for (let i = 0; i < batches.length; i += CONCURRENCY) {
        const settled = await Promise.allSettled(
          batches
            .slice(i, i + CONCURRENCY)
            .map((batch) => yahoo.getBatchQuotes(batch))
        );
        // One throttled chunk should cost us that chunk, not the whole list.
        for (const result of settled) {
          if (result.status === "fulfilled") allQuotes.push(...result.value);
        }
      }

      return allQuotes.filter((quote) => quote.market_cap >= MIN_MARKET_CAP);
    }
  }
  const mockQuotes = await mock.getAllQuotes();
  return mockQuotes.filter((quote) => quote.market_cap >= MIN_MARKET_CAP);
}

export async function getMarketIndices(): Promise<MarketIndexQuote[]> {
  if (FEATURES.ENABLE_REAL_API) {
    return yahoo.getMarketIndices();
  }

  return [
    { symbol: "^DJI", label: "Dow Jones", price: 0, change_percent: 0 },
    { symbol: "^GSPC", label: "S&P 500", price: 0, change_percent: 0 },
    { symbol: "^IXIC", label: "Nasdaq", price: 0, change_percent: 0 },
  ];
}

export async function getBatchPeriodPerformance(
  tickers: string[],
  window: "1D" | "1W" | "1M" | "YTD" | "1Y" | "ALL"
): Promise<Record<string, number>> {
  if (FEATURES.ENABLE_REAL_API) {
    return yahoo.getBatchPeriodPerformance(tickers, window);
  }

  return Object.fromEntries(
    tickers.map((ticker) => [ticker.toUpperCase(), 0])
  );
}

export async function getBatchDailyHistory(
  tickers: string[],
  window: "1W" | "1M" | "YTD" | "1Y" | "ALL"
): Promise<Record<string, Array<{ date: string; close: number }>>> {
  if (FEATURES.ENABLE_REAL_API) {
    return yahoo.getBatchDailyHistory(tickers, window);
  }

  return Object.fromEntries(
    tickers.map((ticker) => [ticker.toUpperCase(), []])
  );
}

export async function getBatchIntradayTrend(
  tickers: string[]
): Promise<Record<string, number[]>> {
  if (FEATURES.ENABLE_REAL_API) {
    return yahoo.getBatchIntradayTrend(tickers);
  }

  return Object.fromEntries(
    tickers.map((ticker) => [ticker.toUpperCase(), []])
  );
}

export async function getBatchBuybackStrength(
  tickers: string[]
): Promise<Record<string, number>> {
  if (FEATURES.ENABLE_REAL_API) {
    return yahoo.getBatchBuybackStrength(tickers);
  }

  return Object.fromEntries(
    tickers.map((ticker) => [ticker.toUpperCase(), 0])
  );
}

export async function getBatchBeta5YMonthly(
  tickers: string[]
): Promise<Record<string, number | null>> {
  if (FEATURES.ENABLE_REAL_API) {
    return yahoo.getBatchBeta5YMonthly(tickers);
  }
  return Object.fromEntries(tickers.map((t) => [t.toUpperCase(), null]));
}

export async function getBatchEarningsInsights(
  tickers: string[]
): Promise<Record<string, EarningsInsight>> {
  if (FEATURES.ENABLE_REAL_API) {
    return yahoo.getBatchEarningsInsights(tickers);
  }

  return Object.fromEntries(
    tickers.map((ticker) => [
      ticker.toUpperCase(),
      {
        ticker: ticker.toUpperCase(),
        company_name: null,
        next_earnings_date: null,
        earnings_timing: "Time TBD",
        est_eps: null,
        est_revenue: null,
        history: [],
        investor_relations_url: null,
        webcast_url: null,
        source: "none",
      } satisfies EarningsInsight,
    ])
  );
}

// ─────────────────────────────────────────────────────────
// Financials
// ─────────────────────────────────────────────────────────

/**
 * Whether a cached financials object actually carries statements.
 *
 * The distinction that matters: an empty set of statements has the right shape
 * and answers nothing. Treating the two as the same is what let a single bad
 * write persist for the life of the cache entry.
 */
function hasStatements(
  value: CompanyFinancials | null | undefined
): value is CompanyFinancials {
  return (
    !!value &&
    Array.isArray(value.income_statement?.annual) &&
    value.income_statement.annual.length > 0
  );
}

/**
 * Yahoo's statements from the cache alone — no call is spent — so an
 * Alpha Vantage bundle can carry cash flow on the defined basis (see
 * lib/dcf/free-cash-flow.ts) wherever Yahoo has the year.
 */
async function cachedYahooFinancials(ticker: string): Promise<CompanyFinancials | null> {
  const cached = await getCachedDataState<unknown>(ticker, "financials-v2", 12 * 60 * 60 * 1000, 7 * 24 * 60 * 60 * 1000);
  if (cached.status === "miss" || !cached.data) return null;
  try {
    return mapTimeSeriesFinancials(ticker, cached.data as Parameters<typeof mapTimeSeriesFinancials>[1]);
  } catch {
    return null;
  }
}

export async function getCompanyFinancials(
  ticker: string
): Promise<CompanyFinancials | null> {
  if (FEATURES.ENABLE_REAL_API) {
    const key = ticker.toUpperCase();
    const alphaCached = await getCachedDataState<CompanyFinancials>(
      key,
      "financials-alpha-v2",
      12 * 60 * 60 * 1000,
      7 * 24 * 60 * 60 * 1000
    );

    // Truthy is not the same as usable. A cache entry holding statements with
    // no rows is a perfectly valid object, and returning it here skipped every
    // check downstream - so one bad write kept a ticker permanently unable to
    // populate, and repairing the fetch changed nothing because this path
    // never reached it.
    if (alphaCached.status !== "miss" && hasStatements(alphaCached.data)) {
      return withDefinedCashFlow(repairAlphaFinancials(alphaCached.data), await cachedYahooFinancials(key));
    }

    return yahoo.getFinancials(ticker, { preferAlphaVantage: false });
  }
  return mock.getCompanyFinancials(ticker);
}

// ─────────────────────────────────────────────────────────
// Full data (single Yahoo call for ticker page)
// ─────────────────────────────────────────────────────────

export async function getFullStockData(ticker: string) {
  if (FEATURES.ENABLE_REAL_API) {
    const key = ticker.toUpperCase();
    const [profile, quote, alphaCached] = await Promise.all([
      yahoo.getProfile(key),
      yahoo.getPrice(key),
      getCachedDataState<CompanyFinancials>(
        key,
        "financials-alpha-v2",
        12 * 60 * 60 * 1000,
        7 * 24 * 60 * 60 * 1000
      ),
    ]);

    const hasAlphaFinancials =
      alphaCached.status !== "miss" && hasStatements(alphaCached.data);
    const financials =
      hasAlphaFinancials && alphaCached.data
        ? withDefinedCashFlow(repairAlphaFinancials(alphaCached.data), await cachedYahooFinancials(key))
        : await yahoo.getFinancials(key, { preferAlphaVantage: false });

    return {
      profile,
      quote,
      financials,
      financialsSource: hasAlphaFinancials ? "alpha-cache" as const : "yahoo" as const,
    };
  }
  // Mock fallback: combine separate calls
  const [profile, quote, financials] = await Promise.all([
    mock.getStockProfile(ticker),
    mock.getStockQuote(ticker),
    mock.getCompanyFinancials(ticker),
  ]);
  return { profile, quote, financials, financialsSource: "mock" as const };
}

// ─────────────────────────────────────────────────────────
// Search
// ─────────────────────────────────────────────────────────

export async function searchTickers(
  query: string,
  limit = 10
): Promise<SearchEntry[]> {
  const normalizedQuery = query.trim().toLowerCase();
  const fallbackResults = await mock.searchTickersByQuery(query, Math.max(limit * 2, 20));

  const score = (entry: SearchEntry): number => {
    const ticker = entry.ticker.toLowerCase();
    const name = entry.name.toLowerCase();
    if (!normalizedQuery) return 10;
    if (ticker === normalizedQuery) return 0;
    if (ticker.startsWith(normalizedQuery)) return 1;
    if (name.startsWith(normalizedQuery)) return 2;
    if (name.includes(normalizedQuery)) return 3;
    if (ticker.includes(normalizedQuery)) return 4;
    return 6;
  };

  if (FEATURES.ENABLE_REAL_API) {
    // Search from Supabase tickers table
    const dbResults = await searchTickersFromDB(query, limit);
    if (dbResults.length > 0) {
      // Keep search universe aligned with global >10B policy.
      const caps = await yahoo.getBatchQuotes(dbResults.map((row) => row.ticker));

      const capMap = new Map(caps.map((quote) => [quote.ticker.toUpperCase(), quote.market_cap]));

      const filtered = dbResults.filter((row) => {
        const cap = capMap.get(row.ticker.toUpperCase()) ?? 0;
        if (cap >= MIN_MARKET_CAP) return true;

        // For empty queries (browsing popular stocks), only show large caps.
        if (!normalizedQuery) return false;

        // For an explicit search: always surface a strong match regardless of
        // market cap — this ensures user-added tickers (e.g. mid/small caps added
        // via the "Add ticker" dialog) appear immediately when searched by symbol
        // or name, even if they are below the >$10B threshold used for broad results.
        const ticker = row.ticker.toLowerCase();
        const name = row.name.toLowerCase();
        const isStrongMatch =
          ticker === normalizedQuery ||
          ticker.startsWith(normalizedQuery) ||
          name.startsWith(normalizedQuery);

        return isStrongMatch;
      });

      const mappedDb: SearchEntry[] = filtered.map((r) => ({
        ticker: r.ticker,
        name: r.name,
        sector: r.sector,
        logo_url: r.logo_url,
        searchText: r.searchText,
      }));

      // Merge DB + fallback so strategic names (e.g. DUOL) still appear
      // if live metadata is temporarily incomplete.
      const merged = new Map<string, SearchEntry>();
      for (const entry of [...mappedDb, ...fallbackResults]) {
        const key = entry.ticker.toUpperCase();
        if (!merged.has(key)) merged.set(key, entry);
      }

      return Array.from(merged.values())
        .sort((a, b) => {
          const scoreDiff = score(a) - score(b);
          if (scoreDiff !== 0) return scoreDiff;
          return a.ticker.localeCompare(b.ticker);
        })
        .slice(0, limit);
    }
  }

  // Fallback to local mock search index
  return fallbackResults.slice(0, limit);
}

// ─────────────────────────────────────────────────────────
// Watchlist (temporary — will be replaced by Supabase auth)
// ─────────────────────────────────────────────────────────

export async function getWatchlistTickers(): Promise<string[]> {
  return mock.getDefaultWatchlistTickers();
}

export {
  getEarningsDetailData,
  prewarmEarningsDetailCacheForTickers,
  getTranscriptPeriods,
  getTranscriptDocument,
};

export type {
  EarningsDetailData,
};
