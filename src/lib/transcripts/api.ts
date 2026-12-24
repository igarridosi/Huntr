import type { FiscalQuarter, TranscriptPeriod, TranscriptTurn } from "@/types/transcript";
import type { TranscriptSummary } from "./summary";

/** What travels between /api/transcripts and the page. Safe to import from either side. */

export const MAX_COMPANIES = 3;
export const MAX_DOWNLOADS = 4;

export interface Allowance {
  /** Opened today: they open again for free. */
  companies: string[];
  downloads: number;
  /** When a new day starts, in UTC. */
  renewsAt: string;
}

export type StatusAnswer = { access: "closed" | "guest" } | { access: "open"; allowance: Allowance };

export interface ListedPeriod extends TranscriptPeriod {
  /** Already in Huntr: opening it downloads nothing. */
  saved: boolean;
  summary: boolean;
}

export type OpenFailure =
  /** Three companies opened today. */
  | "no_credits"
  /** Four new downloads made today by this account. */
  | "no_downloads"
  /** The day's requests are spent, everyone's together. */
  | "cap_reached"
  /** The provider itself says no more for now. */
  | "limit"
  | "missing"
  | "error";

export interface OpenedTranscript extends FiscalQuarter {
  outcome: "ready";
  ticker: string;
  turns: TranscriptTurn[];
  summary: TranscriptSummary | null;
  /** There may be a summary: it could not be read. */
  summaryFailed: boolean;
}

export type OpenAnswer = (OpenedTranscript | { outcome: OpenFailure }) & { allowance: Allowance | null };
