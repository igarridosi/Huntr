import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import type { FiscalQuarter, RawTurn } from "@/types/transcript";
import { MAX_COMPANIES, MAX_DOWNLOADS, type Allowance } from "./api";
import { quarterKey } from "./periods";
import type { TranscriptSummary } from "./summary";

/**
 * The transcript tables (migration 017), which only the service role can
 * reach. `user` is null for the maintenance scripts: no credits, same daily
 * ceiling. Every function throws when the database cannot be asked.
 */

type Reserved =
  | { outcome: "ready"; turns: RawTurn[] }
  | { outcome: "download"; lease: string; day: string }
  | { outcome: "busy" }
  | { outcome: "missing" | "no_credits" | "no_downloads" | "cap_reached" };

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await createAdminClient().rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

const nextUtcDay = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
};

export async function readAllowance(user: string): Promise<Allowance> {
  const used = await call<{ companies: string[]; downloads: number }>("transcript_allowance", { p_user: user });
  return { ...used, renewsAt: nextUtcDay() };
}

/** Hands the transcript over, or reserves the credit and the request to download it. */
export const reserve = (user: string | null, ticker: string, period: FiscalQuarter, apiCap: number) =>
  call<Reserved>("transcript_open", {
    p_user: user,
    p_ticker: ticker,
    p_year: period.year,
    p_quarter: period.quarter,
    p_max_companies: MAX_COMPANIES,
    p_max_downloads: MAX_DOWNLOADS,
    p_api_cap: apiCap,
  });

/** Stores what came back and settles the credit. `turns` null: nothing did. */
export const settle = (
  user: string | null,
  ticker: string,
  period: FiscalQuarter,
  { lease, day }: { lease: string; day: string },
  turns: RawTurn[] | null,
  missing: boolean
) =>
  call<null>("transcript_finish", {
    p_user: user,
    p_day: day,
    p_ticker: ticker,
    p_year: period.year,
    p_quarter: period.quarter,
    p_lease: lease,
    p_turns: turns,
    p_missing: missing,
  });

/** The quarters of a company already stored, and the ones with a summary, as "2027Q2". */
export async function storedQuarters(ticker: string): Promise<{ saved: Set<string>; summaries: Set<string> }> {
  const db = createAdminClient();
  const [transcripts, summaries] = await Promise.all([
    db.from("transcripts").select("fiscal_year, fiscal_quarter").eq("ticker", ticker).eq("status", "found"),
    db.from("transcript_summaries").select("fiscal_year, fiscal_quarter").eq("ticker", ticker),
  ]);
  const error = transcripts.error ?? summaries.error;
  if (error) throw new Error(`stored quarters: ${error.message}`);
  const keys = (rows: Array<{ fiscal_year: number; fiscal_quarter: number }> | null) =>
    new Set((rows ?? []).map((r) => quarterKey({ year: r.fiscal_year, quarter: r.fiscal_quarter })));
  return { saved: keys(transcripts.data), summaries: keys(summaries.data) };
}

const at = (ticker: string, { year, quarter }: FiscalQuarter) => ({ ticker, fiscal_year: year, fiscal_quarter: quarter });

/** A stored transcript, without credits: for the scripts, never for a reader. */
export async function readStored(ticker: string, period: FiscalQuarter): Promise<RawTurn[] | null> {
  const { data, error } = await createAdminClient()
    .from("transcripts").select("turns").match(at(ticker, period)).eq("status", "found").maybeSingle();
  if (error) throw new Error(`transcript: ${error.message}`);
  return (data?.turns as RawTurn[] | undefined) ?? null;
}

export async function readSummary(ticker: string, period: FiscalQuarter): Promise<TranscriptSummary | null> {
  const { data, error } = await createAdminClient()
    .from("transcript_summaries").select("summary").match(at(ticker, period)).maybeSingle();
  if (error) throw new Error(`summary: ${error.message}`);
  return (data?.summary as TranscriptSummary | undefined) ?? null;
}

export async function saveSummary(ticker: string, period: FiscalQuarter, summary: TranscriptSummary): Promise<void> {
  const { error } = await createAdminClient()
    .from("transcript_summaries")
    .upsert({ ...at(ticker, period), summary, updated_at: new Date().toISOString() });
  if (error) throw new Error(`summary: ${error.message}`);
}
