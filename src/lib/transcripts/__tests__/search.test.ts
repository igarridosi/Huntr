import { describe, expect, it } from "vitest";
import { findSpans, searchPattern, searchTurns } from "../search";

const find = (text: string, query: string) => {
  const pattern = searchPattern(query);
  return pattern ? findSpans(text, pattern).map(([a, b]) => text.slice(a, b)) : null;
};

describe("searching a call", () => {
  it("ignores case and finds the word with its endings", () => {
    expect(find("Margins rose. Gross margin was the best margin.", "margin")).toEqual(["Margin", "margin", "margin"]);
  });

  it("starts at a word, and takes two letters as the whole word", () => {
    expect(find("We said AI is our aim. AI-driven, AIs, again.", "ai")).toEqual(["AI", "AI", "AI"]);
    expect(find("DAUs and DAU growth", "dau")).toEqual(["DAU", "DAU"]);
  });

  it("does not find part of a figure", () => {
    expect(find("23% up from 123, 2.23, 230 and 23.5; then 23.", "23")).toEqual(["23", "23"]);
    expect(find("$123 million and $12 million", "$12")).toEqual(["$12"]);
  });

  it("treats spaces and hyphens, and both kinds of apostrophe, alike", () => {
    expect(find("year-over-year, year over year", "year over year")).toHaveLength(2);
    expect(find("year-over-year, year over year", "year-over-year")).toHaveLength(2);
    expect(find("we\u2019re and we're", "we're")).toHaveLength(2);
  });

  it("reads what is typed as text, not as a pattern", () => {
    expect(find("e.l.f. Beauty (NYSE) and elf", "e.l.f.")).toEqual(["e.l.f."]);
    for (const odd of ["(", ".*", "[a", "\\", "<b>", "--", "a+)"]) expect(() => find("some text", odd)).not.toThrow();
    expect(find("some text", ".*")).toEqual([]);
  });

  it("numbers the matches through the whole call", () => {
    const { found, total } = searchTurns([["margin, margin", "nothing"], ["a margin"]], "margin");
    expect(total).toBe(3);
    expect(found.map((turn) => turn.map((p) => p.first))).toEqual([[0, 2], [2]]);
  });

  it("lists each sentence once, with all its matches", () => {
    const text = "We like chess. Chess grows faster than e.l.f. Beauty and chess clubs. Math is fine. Is it chess?";
    const { phrases, total } = searchTurns([["Nothing here."], [text]], "chess");
    expect(total).toBe(4);
    expect(phrases.map((p) => [p.turn, p.first, p.text])).toEqual([
      [1, 0, "We like chess."],
      [1, 1, "Chess grows faster than e.l.f. Beauty and chess clubs."],
      [1, 3, "Is it chess?"],
    ]);
    expect(phrases.flatMap((p) => p.spans.map(([a, b]) => p.text.slice(a, b)))).toEqual(["chess", "Chess", "chess", "chess"]);
  });

  it("needs two characters", () => {
    expect(find("a b", " a ")).toBeNull();
  });
});
