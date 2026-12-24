import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { checkSummary, evaluate, type Point, type TranscriptSummary } from "../summary";

/** An invented company, the one in scripts/transcripts/example-summary.json. */
const CALLS = new Map([
  ["2027Q1", [
    { n: 1, text: "Welcome to the first quarter call." },
    { n: 2, text: "Net sales were $200 million and gross margin was 41%. Freight costs are temporary." },
  ]],
  ["2027Q2", [
    { n: 1, text: "Welcome to the second quarter call." },
    { n: 2, text: "Net sales were $220 million, up 15 percent from last year, between $210 and $230 million as we said. Gross margin was 40.5%, down 50 basis points. We opened 12 stores and sold two million units of GLP-1 bars. We raise our sales outlook." },
    { n: 3, text: "When will freight ease?" },
    { n: 4, text: "We are working on it." },
  ]],
]);
const example = (): TranscriptSummary => JSON.parse(fs.readFileSync(path.join(process.cwd(), "scripts/transcripts/example-summary.json"), "utf8"));
const NOW = [{ quarter: "2027Q2", turn: 2 }];

/** The example with this as its only point below the surface. */
const withPoint = (point: Partial<Point>) => checkSummary({ ...example(), beneathTheSurface: [{ text: "Text.", cites: NOW, ...point }] }, CALLS);
const errors = (result: ReturnType<typeof checkSummary>) => ("errors" in result ? result.errors : []);

describe("importing a summary", () => {
  it("takes the documented example as it is", () => {
    expect(checkSummary(example(), CALLS)).toEqual({ summary: example() });
  });

  it("refuses an invented figure", () => {
    expect(errors(withPoint({ text: "Net sales were $245 million." }))).toEqual([expect.stringContaining('"245 million" is not in the cited turns')]);
    // Said in the call, but not where it is cited.
    expect(errors(withPoint({ text: "We opened 12 stores.", cites: [{ quarter: "2027Q2", turn: 4 }] }))).toHaveLength(1);
  });

  it.each([
    "Margin fell 50 bps to 40.5 percent.",
    "Sales were $0.22 billion in fiscal 2027.",
    "Sales were $220M, inside the 210 to 230 million range.",
    "Units reached 2 million in Q2 2027, up from 2026.",
    "Bars for GLP-1 users, fifteen percent growth.",
  ])("reads the same figure written another way: %s", (text) => {
    expect(errors(withPoint({ text }))).toEqual([]);
  });

  it.each([
    "Sales grew 15 million.",
    "Margin fell 50%.",
    "Sales grew fourteen percent.",
    "Sales grew mid-20%.",
    "Sales of USD245 million.",
    "It sells an H200.",
    "Target set for 2035.",
    "Sales of 2,027 units.",
  ])("does not take a changed or disguised one: %s", (text) => {
    expect(errors(withPoint({ text })).length).toBeGreaterThan(0);
  });

  it("works out what is marked as calculated", () => {
    const cites = [{ quarter: "2027Q1", turn: 2 }, ...NOW];
    const calc = (value: string, operation: string) => errors(withPoint({ text: `It moved ${value}.`, cites, calculated: [{ value, operation }] }));
    expect(calc("10%", "(220 - 200) / 200 * 100")).toEqual([]);
    expect(calc("$20 million", "220 − 200")).toEqual([]);
    expect(calc("0.5 points", "40.5 - 41")).toEqual([]);
    expect(calc("11%", "(220 - 200) / 200 * 100")).toEqual([expect.stringContaining("gives 10, not 11%")]);
    expect(calc("25%", "(250 - 200) / 200 * 100")).toEqual([expect.stringContaining("250 is not in the cited turns")]);
    expect(calc("10%", "process.exit()")).not.toEqual([]);
  });

  it("asks every point for turns that exist", () => {
    expect(errors(withPoint({ cites: [] }))[0]).toContain("cites: has 0");
    expect(errors(withPoint({ cites: [{ quarter: "2027Q2", turn: 9 }] }))[0]).toContain("has no turn 9");
    expect(errors(withPoint({ cites: [{ quarter: "2026Q2", turn: 1 }] }))[0]).toContain("not one of this summary's quarters");
  });

  it.each(["We recommend it.", "A buy rating looks fair.", "It trades below our price target.", "This helps your portfolio."])("refuses advice: %s", (text) => {
    expect(errors(withPoint({ text }))[0]).toContain("investment advice");
  });

  it("refuses what is not the format", () => {
    expect(errors(checkSummary(null, CALLS))).toHaveLength(1);
    expect(errors(checkSummary({ ...example(), rating: "buy" }, CALLS))[0]).toContain('"rating" is not part');
    expect(errors(checkSummary({ ...example(), previousQuarter: "2026Q4" }, CALLS))[0]).toContain('must be "2027Q1"');
    expect(errors(checkSummary({ ...example(), conclusion: { text: "One thing. Two things. Three things.", cites: NOW } }, CALLS))[0]).toContain("one or two sentences");
    expect(errors(checkSummary(example(), new Map([["2027Q2", CALLS.get("2027Q2")!]])))[0]).toContain("export it first");
  });
});

describe("evaluate", () => {
  it("does sums, and only sums", () => {
    expect(evaluate("2 + 3 * (4 - 1) / 3")).toBe(5);
    expect(evaluate("1,000 × 2")).toBe(2000);
    for (const bad of ["", "2 +", "(2", "2 3", "2 ** 3", "a + 1", "1 / 0"]) expect(evaluate(bad)).toBeNull();
  });
});
