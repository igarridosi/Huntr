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

const PARAGRAPH = 480;

/**
 * Where to break a turn on the page. The provider sends ten minutes of
 * speech as one line; it is cut after a sentence every few lines, and not a
 * word is changed. "e.l.f. Beauty" does not end a sentence: two letters or
 * digits must come before the full stop.
 */
export function paragraphs(text: string): string[] {
  return text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      const out: string[] = [];
      let current = "";
      for (const sentence of line.split(/(?<=[a-z0-9%)]{2}[.!?])\s+(?=[A-Z"'])/)) {
        current = current ? `${current} ${sentence}` : sentence;
        if (current.length >= PARAGRAPH) {
          out.push(current);
          current = "";
        }
      }
      return current ? [...out, current] : out;
    });
}
