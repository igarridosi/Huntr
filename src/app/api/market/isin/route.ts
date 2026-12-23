/**
 * Yahoo's listings for a list of ISINs (broker history import)
 * ══════════════════════════════════════════════════════════════════════════════
 *
 *   GET /api/market/isin?isins=US26856L1035  →  { "US26856L1035": [{ symbol, name }] }
 *
 * An empty list means Yahoo has none for it. If one could not be asked about
 * the whole request fails, so an outage never looks like an unknown company.
 */

import { NextRequest, NextResponse } from "next/server";
import { searchIsin } from "@/lib/api/yahoo";
import { ISIN_RE, MAX_ISINS, TICKER_RE, type Listing } from "@/lib/portfolio/identify";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CONCURRENCY = 6;

export async function GET(req: NextRequest) {
  const isins = [...new Set((req.nextUrl.searchParams.get("isins") ?? "").split(",").filter(Boolean))];
  if (isins.length === 0 || isins.length > MAX_ISINS || !isins.every((isin) => ISIN_RE.test(isin))) {
    return NextResponse.json({ error: "Invalid ISINs" }, { status: 400 });
  }
  const found: Record<string, Listing[]> = {};
  let failed = false;
  const queue = isins.values();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (const isin of queue) {
        const listings = await searchIsin(isin).catch(() => null);
        if (listings) found[isin] = listings.filter((l) => TICKER_RE.test(l.symbol));
        else failed = true;
      }
    })
  );
  return failed ? NextResponse.json({ error: "Upstream failure" }, { status: 502 }) : NextResponse.json(found);
}
