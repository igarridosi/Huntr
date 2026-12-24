/**
 * GET /api/transcripts/periods?ticker=ELF: the last eight fiscal quarters
 * reported, and which are already in Huntr. Spends nothing: the quarters come
 * from Yahoo, never from Alpha Vantage.
 */

import type { NextRequest } from "next/server";
import type { ListedPeriod } from "@/lib/transcripts/api";
import { forReader, privateJson, TICKER_RE } from "@/lib/transcripts/http";
import { listPeriods } from "@/lib/transcripts/open";
import { quarterKey } from "@/lib/transcripts/periods";
import { storedQuarters } from "@/lib/transcripts/store";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return forReader(async () => {
    const ticker = req.nextUrl.searchParams.get("ticker")?.toUpperCase() ?? "";
    if (!TICKER_RE.test(ticker)) return privateJson({ error: "Invalid request" }, 400);
    const [periods, stored] = await Promise.all([listPeriods(ticker), storedQuarters(ticker)]);
    return privateJson({
      periods: periods.map((p): ListedPeriod => ({ ...p, saved: stored.saved.has(quarterKey(p)), summary: stored.summaries.has(quarterKey(p)) })),
    });
  });
}
