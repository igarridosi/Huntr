/** One turn of the call as the provider sends it, kept whole. */
export interface RawTurn {
  speaker: string;
  /** "Chief Financial Officer", "Analyst"… Empty when not given. */
  title: string;
  content: string;
  sentiment: number | null;
}

export type SpeakerRole = "operator" | "executive" | "analyst" | "other";

/** What the page shows. `n` counts from 1 and is what a summary cites. */
export interface TranscriptTurn {
  n: number;
  speaker: string;
  title: string;
  role: SpeakerRole;
  text: string;
}

/** A fiscal quarter, the company's own: e.l.f.'s Q2 2027 ended in September 2026. */
export interface FiscalQuarter {
  year: number;
  quarter: number;
}

export interface TranscriptPeriod extends FiscalQuarter {
  /** Month the quarter ended, YYYY-MM. */
  ended: string;
  /** Day the results came out; null for the quarters Yahoo no longer dates. */
  reported: string | null;
}
