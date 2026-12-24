import "server-only";
import { fetchEarningsCallTranscript, readAlphaThrottleState } from "@/lib/api/alphavantage";
import { getReportedQuarters } from "@/lib/api/yahoo";
import type { FiscalQuarter, RawTurn, TranscriptPeriod } from "@/types/transcript";
import type { OpenFailure } from "./api";
import { fiscalPeriods, PERIODS_SHOWN, quarterKey } from "./periods";
import { reserve, settle } from "./store";

const DEFAULT_API_CAP = 10;
/** Waiting for someone else's download, plus one of our own, fits in a 60-second request. */
const WAIT_MS = 25_000;
const POLL_MS = 1_500;

/** Requests the whole site may send in a UTC day. 0 sends none. */
export function dailyApiCap(): number {
  const raw = process.env.TRANSCRIPTS_DAILY_API_CAP?.trim();
  return raw && /^\d+$/.test(raw) ? Number(raw) : DEFAULT_API_CAP;
}

export async function listPeriods(ticker: string, count = PERIODS_SHOWN): Promise<TranscriptPeriod[]> {
  return fiscalPeriods(await getReportedQuarters(ticker), count);
}

/**
 * Why a download would be pointless, before spending anything on it: no key,
 * the provider is refusing requests, or the company never had that quarter.
 * What is stored opens all the same.
 */
async function whyNotDownload(user: string | null, ticker: string, period: FiscalQuarter, apiKey: string | undefined): Promise<OpenFailure | null> {
  if (!apiKey) return "error";
  if (user === null) return null; // The scripts are told exactly what to ask for.
  const [cooldown, periods] = await Promise.all([
    readAlphaThrottleState(apiKey).catch(() => null),
    // One more than the page lists: a summary cites the quarter before its own.
    listPeriods(ticker, PERIODS_SHOWN + 1).catch(() => null),
  ]);
  if (!periods) return "error";
  if (!periods.some((p) => quarterKey(p) === quarterKey(period))) return "missing";
  return cooldown ? "limit" : null;
}

/**
 * A transcript, from storage or downloaded, with the credit settled either
 * way. The database decides who downloads (migration 017); whoever arrives
 * meanwhile waits here for that one download instead of sending another.
 */
export async function openTranscript(
  user: string | null,
  ticker: string,
  period: FiscalQuarter
): Promise<{ outcome: "ready"; turns: RawTurn[] } | { outcome: OpenFailure }> {
  const apiKey = process.env.ALPHAVANTAGE_API_KEY?.trim();
  const blocked = await whyNotDownload(user, ticker, period, apiKey);
  const deadline = Date.now() + WAIT_MS;

  let got = await reserve(user, ticker, period, blocked ? 0 : dailyApiCap());
  while (got.outcome === "busy" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    got = await reserve(user, ticker, period, blocked ? 0 : dailyApiCap());
  }
  if (got.outcome === "busy") return { outcome: "error" };
  // With no requests allowed, the ceiling is always what answers.
  if (got.outcome === "cap_reached" && blocked) return { outcome: blocked };
  if (got.outcome !== "download") return got;

  const answer = await fetchEarningsCallTranscript(ticker, period, apiKey!);
  const turns = answer.status === "found" ? answer.turns : null;
  const store = () => settle(user, ticker, period, got, turns, answer.status === "missing");
  // Once more if it fails: a transcript that is not stored was a request for
  // nothing. If that fails too, the reservation runs out by itself and the
  // credit comes back, so the reader must not get the text either.
  await store().catch(store);
  return answer.status === "found" ? { outcome: "ready", turns: answer.turns } : { outcome: answer.status };
}
