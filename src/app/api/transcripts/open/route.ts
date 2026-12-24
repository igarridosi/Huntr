/**
 * POST /api/transcripts/open { ticker, quarter: "2027Q2" }
 *
 * The transcript and its summary. The first quarter opened of a company
 * spends one of the day's credits, so it is a POST: no prefetch or link can
 * spend one. Credits and ceilings are explained in migration 017.
 */

import type { NextRequest } from "next/server";
import type { OpenAnswer, OpenFailure } from "@/lib/transcripts/api";
import { forReader, privateJson, TICKER_RE } from "@/lib/transcripts/http";
import { openTranscript } from "@/lib/transcripts/open";
import { parseQuarterKey } from "@/lib/transcripts/periods";
import { readAllowance, readSummary } from "@/lib/transcripts/store";
import { toTurns } from "@/lib/transcripts/turns";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const STATUS: Record<OpenFailure, number> = { no_credits: 429, no_downloads: 429, cap_reached: 429, limit: 503, missing: 404, error: 502 };

export async function POST(req: NextRequest) {
  return forReader(async (userId) => {
    const body = (await req.json().catch(() => null)) as { ticker?: unknown; quarter?: unknown } | null;
    const ticker = typeof body?.ticker === "string" ? body.ticker.toUpperCase() : "";
    const period = typeof body?.quarter === "string" ? parseQuarterKey(body.quarter) : null;
    if (!TICKER_RE.test(ticker) || !period) return privateJson({ error: "Invalid request" }, 400);

    const got = await openTranscript(userId, ticker, period);
    // From here on the credit is settled: what else fails is said, not thrown.
    const failed = (error: unknown) => console.error("[Transcripts]", error instanceof Error ? error.message : error);
    let summaryFailed = false;
    const [allowance, summary] = await Promise.all([
      readAllowance(userId).catch((e) => (failed(e), null)),
      got.outcome === "ready" ? readSummary(ticker, period).catch((e) => (failed(e), (summaryFailed = true), null)) : null,
    ]);
    if (got.outcome !== "ready") return privateJson<OpenAnswer>({ outcome: got.outcome, allowance }, STATUS[got.outcome]);
    return privateJson<OpenAnswer>({ outcome: "ready", ticker, ...period, turns: toTurns(got.turns), summary, summaryFailed, allowance });
  });
}
