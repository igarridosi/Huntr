/**
 * The browser's side of /api/market/snapshots: a list's profiles and quotes
 * in one request, instead of two Server Actions per company.
 */

import type { QueryClient } from "@tanstack/react-query";
import { QUERY_KEYS } from "@/lib/constants";
import type { StockSnapshot } from "@/types/stock";

/** The most companies one request may ask for; longer lists go in blocks. */
export const MAX_SNAPSHOT_TICKERS = 100;

/** The market data could not be read, which says nothing about the companies asked for. */
export class MarketDataUnavailableError extends Error {
  override name = "MarketDataUnavailableError";
}

/** One block. A 400 is about what was asked; anything else is an outage. */
async function fetchBlock(block: string[]): Promise<Record<string, StockSnapshot>> {
  let res: Response;
  try {
    res = await fetch(`/api/market/snapshots?tickers=${encodeURIComponent(block.join(","))}`);
    if (res.ok) return await res.json();
  } catch (error) {
    throw new MarketDataUnavailableError("Stock snapshots failed: no answer", { cause: error });
  }
  const message = `Stock snapshots failed: ${res.status}`;
  throw res.status === 400 ? new Error(message) : new MarketDataUnavailableError(message);
}

/**
 * Snapshots by ticker (upper case). Throws if any block fails, so a failed
 * request is never mistaken for companies that do not exist.
 */
export async function fetchStockSnapshots(tickers: readonly string[]): Promise<Record<string, StockSnapshot>> {
  const unique = Array.from(new Set(tickers.map((t) => t.trim().toUpperCase()).filter(Boolean)));
  const blocks: string[][] = [];
  for (let i = 0; i < unique.length; i += MAX_SNAPSHOT_TICKERS) {
    blocks.push(unique.slice(i, i + MAX_SNAPSHOT_TICKERS));
  }
  return Object.assign({}, ...(await Promise.all(blocks.map(fetchBlock))));
}

/**
 * Which of these companies exist. Throws `MarketDataUnavailableError` if a
 * single one could not be asked about, so nothing is decided on a guess.
 */
export async function findKnownTickers(tickers: readonly string[]): Promise<Set<string>> {
  const snapshots = await fetchStockSnapshots(tickers);
  const known = new Set<string>();
  for (const raw of tickers) {
    const ticker = raw.trim().toUpperCase();
    if (!ticker) continue;
    const snapshot = snapshots[ticker];
    if (!snapshot || snapshot.unavailable) {
      throw new MarketDataUnavailableError(`No market data for ${ticker}`);
    }
    if (snapshot.profile) known.add(ticker);
  }
  return known;
}

/**
 * Each item with its company's profile and quote, in the order given and with
 * everything it already carried. What arrives is also left in the cache the
 * company's own page reads, unless something newer is there.
 */
export async function withSnapshots<T extends { ticker: string }>(
  items: readonly T[],
  queryClient: QueryClient
): Promise<Array<T & StockSnapshot>> {
  const askedAt = Date.now();
  const snapshots = await fetchStockSnapshots(items.map((item) => item.ticker));

  const keep = (queryKey: readonly unknown[], value: unknown) => {
    if (!value) return;
    const cached = queryClient.getQueryState(queryKey);
    if (cached?.data && cached.dataUpdatedAt >= askedAt) return;
    queryClient.setQueryData(queryKey, value, { updatedAt: askedAt });
  };
  for (const [ticker, { profile, quote }] of Object.entries(snapshots)) {
    keep(QUERY_KEYS.STOCK_PROFILE(ticker), profile);
    keep(QUERY_KEYS.STOCK_QUOTE(ticker), quote);
  }

  return items.map((item) => {
    const snapshot = snapshots[item.ticker.trim().toUpperCase()];
    return { ...item, profile: snapshot?.profile ?? null, quote: snapshot?.quote ?? null };
  });
}
