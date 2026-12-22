/**
 * Profile and quote per ticker (watchlists, portfolios, CSV import)
 * ══════════════════════════════════════════════════════════════════════════════
 *
 *   GET /api/market/snapshots?tickers=AAPL,MSFT
 *
 * One request for a whole list. It used to be two Server Actions per company,
 * and the browser runs actions one at a time: a dozen companies held the rest
 * of the page behind them.
 *
 * Built from the single-ticker reads, not `getBatchProfiles`: that one leaves
 * sector, industry and description empty, and the portfolio groups by sector.
 *
 * A company whose profile is null carries `unavailable: true` when it could
 * not be asked about; without it, the company does not exist.
 */

import { NextRequest, NextResponse } from "next/server";
import * as dataService from "@/lib/api";
import { MAX_SNAPSHOT_TICKERS } from "@/lib/stock-snapshots";
import type { StockLookup, StockSnapshot } from "@/types/stock";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TICKER_RE = /^[A-Z0-9.\-^]{1,12}$/;
/** Companies read at once; each is a profile and a quote. */
const CONCURRENCY = 8;

export async function GET(req: NextRequest) {
  const tickers = Array.from(
    new Set(
      (req.nextUrl.searchParams.get("tickers") ?? "")
        .split(",")
        .map((t) => t.trim().toUpperCase())
        .filter(Boolean)
    )
  );
  if (tickers.length === 0 || tickers.length > MAX_SNAPSHOT_TICKERS || !tickers.every((t) => TICKER_RE.test(t))) {
    return NextResponse.json({ error: "Invalid tickers" }, { status: 400 });
  }

  const snapshots: Record<string, StockSnapshot> = {};
  let reachable = false;
  // A failed read costs that field of that company, not the list.
  const read = async <T>(
    ticker: string,
    lookup: (ticker: string) => Promise<StockLookup<T>>
  ): Promise<StockLookup<T>> => {
    try {
      const result = await lookup(ticker);
      if (result.status !== "unavailable") reachable = true;
      return result;
    } catch (error) {
      console.error(`[snapshots] ${ticker} failed:`, error);
      return { status: "unavailable", data: null };
    }
  };

  const queue = tickers.values();
  const worker = async () => {
    for (const ticker of queue) {
      const [profile, quote] = await Promise.all([
        read(ticker, dataService.lookupStockProfile),
        read(ticker, dataService.lookupStockQuote),
      ]);
      // A profile proves the company exists; without one, both reads have to
      // agree that it does not.
      const unsure = !profile.data && (profile.status === "unavailable" || quote.status !== "missing");
      snapshots[ticker] = {
        profile: profile.data,
        quote: quote.data,
        ...(unsure ? { unavailable: true as const } : {}),
      };
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tickers.length) }, worker));

  // Nothing could be read at all: an outage, not a list of unknown companies.
  if (!reachable) {
    return NextResponse.json({ error: "Upstream failure" }, { status: 502 });
  }
  return NextResponse.json(snapshots);
}
