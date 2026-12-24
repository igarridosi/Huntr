import type { RawTurn, SpeakerRole, TranscriptTurn } from "@/types/transcript";

const EXECUTIVE =
  /\b(chief|c[efotmr]o|president|chair(man|woman|person)?|founder|vice president|[se]?vp|investor relations|treasurer|head of|general counsel|director|controller)\b/i;

/** From the title alone; the name only tells the operator apart, who often comes without one. */
export function roleOf(title: string, speaker: string): SpeakerRole {
  // Only when that is all it says: some calls give "VP of Investor Relations / Operator".
  if ([title, speaker].some((s) => /^(conference )?operator$/i.test(s.trim()))) return "operator";
  if (/\banalysts?\b|\bmanaging director\b/i.test(title)) return "analyst";
  return EXECUTIVE.test(title) ? "executive" : "other";
}

export const toTurns = (raw: readonly RawTurn[]): TranscriptTurn[] =>
  raw.map(({ speaker, title, content }, i) => ({ n: i + 1, speaker, title, role: roleOf(title, speaker), text: content }));
