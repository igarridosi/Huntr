import { sentences } from "./turns";

/** Where a match starts and ends in the text it was found in. */
export type Span = readonly [start: number, end: number];

/** Shorter than this finds everything and tells nothing. */
export const MIN_QUERY = 2;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * What the reader typed, as a pattern. It is matched from the start of a
 * word, so "margin" finds "margins" and "AI" does not find "said"; two
 * letters must be the whole word, or "AI" would find "aim". A space also
 * finds a hyphen and the other way round: transcripts write both "year over
 * year" and "year-over-year". Null when there is too little to search.
 */
export function searchPattern(query: string): RegExp | null {
  const typed = query.trim();
  if (typed.length < MIN_QUERY) return null;
  const body = typed
    .split(/[\s\-\u2010-\u2015]+/)
    .filter(Boolean)
    .map((word) => escape(word).replace(/['\u2018\u2019]/g, "['\u2018\u2019]").replace(/["\u201c\u201d]/g, '["\u201c\u201d]'))
    .join("[\\s\\-\u2010-\u2015]+");
  if (!body) return null;

  const before = /^\d/.test(typed) ? "(?<![\\p{L}\\p{N}]|\\d[.,])" : /^\p{L}/u.test(typed) ? "(?<![\\p{L}\\p{N}])" : "";
  const after = /^\p{L}{2}$/u.test(typed) ? "(?=s?(?![\\p{L}\\p{N}]))" : /\d$/.test(typed) ? "(?!\\d|[.,]\\d)" : "";
  return new RegExp(before + body + after, "giu");
}

export const findSpans = (text: string, pattern: RegExp): Span[] =>
  Array.from(text.matchAll(pattern), (m) => [m.index, m.index + m[0].length] as const);

/** A sentence that has matches, its spans counted from its own start. */
export interface Phrase {
  /** The position of its turn in the call. */
  turn: number;
  text: string;
  spans: Span[];
  /** The number of its first match in the whole call. */
  first: number;
}

/** Every paragraph with its matches; `first` is how many come before it, so each has a number of its own. */
export function searchTurns(turns: readonly (readonly string[])[], query: string) {
  const pattern = searchPattern(query);
  const phrases: Phrase[] = [];
  let total = 0;
  const found = turns.map((paragraphs, turn) =>
    paragraphs.map((text) => {
      const spans = pattern ? findSpans(text, pattern) : [];
      const first = total;
      total += spans.length;
      if (spans.length > 0) {
        for (const [start, end] of sentences(text)) {
          const at = spans.findIndex(([s]) => s >= start && s < end);
          if (at < 0) continue;
          const inside = spans.filter(([s]) => s >= start && s < end);
          phrases.push({
            turn,
            text: text.slice(start, end),
            spans: inside.map(([s, e]) => [s - start, Math.min(e, end) - start] as const),
            first: first + at,
          });
        }
      }
      return { text, spans, first };
    })
  );
  return { found, total, phrases };
}
