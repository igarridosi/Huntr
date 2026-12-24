import { describe, expect, it } from "vitest";
import { fiscalPeriods, parseQuarterKey, previousQuarter, quarterKey, type ReportedQuarter } from "../periods";

/** The last four quarters as Yahoo named them in December 2026. */
const row = (fiscal: string, ended: string, reported: string): ReportedQuarter => ({ fiscal, ended, reported });
const YAHOO = {
  // The year ends in March.
  ELF: [
    row("3Q2026", "2025-12-31", "2026-02-04"),
    row("4Q2026", "2026-03-31", "2026-05-20"),
    row("1Q2027", "2026-06-30", "2026-08-05"),
    row("2Q2027", "2026-09-30", "2026-11-04"),
  ],
  // The year ends in January.
  NVDA: [
    row("4Q2026", "2026-01-31", "2026-02-25"),
    row("1Q2027", "2026-04-30", "2026-05-20"),
    row("2Q2027", "2026-07-31", "2026-08-26"),
    row("3Q2027", "2026-10-31", "2026-11-17"),
  ],
  ASML: [
    row("4Q2025", "2025-12-31", "2026-01-28"),
    row("1Q2026", "2026-03-31", "2026-04-15"),
    row("2Q2026", "2026-06-30", "2026-07-14"),
    row("3Q2026", "2026-09-30", "2026-10-14"),
  ],
  KO: [
    row("4Q2025", "2025-12-31", "2026-02-10"),
    row("1Q2026", "2026-03-31", "2026-04-28"),
    row("2Q2026", "2026-06-30", "2026-07-28"),
    row("3Q2026", "2026-09-30", "2026-10-27"),
  ],
};

describe("fiscal quarters", () => {
  it("calls e.l.f.'s November 2026 results Q2 2027, not Q3 2026", () => {
    expect(fiscalPeriods(YAHOO.ELF)[0]).toEqual({ year: 2027, quarter: 2, ended: "2026-09", reported: "2026-11-04" });
  });

  it.each([
    ["ELF", "2027Q2 2027Q1 2026Q4 2026Q3 2026Q2 2026Q1 2025Q4 2025Q3"],
    ["NVDA", "2027Q3 2027Q2 2027Q1 2026Q4 2026Q3 2026Q2 2026Q1 2025Q4"],
    ["ASML", "2026Q3 2026Q2 2026Q1 2025Q4 2025Q3 2025Q2 2025Q1 2024Q4"],
    ["KO", "2026Q3 2026Q2 2026Q1 2025Q4 2025Q3 2025Q2 2025Q1 2024Q4"],
  ] as const)("gives the last eight of %s", (ticker, expected) => {
    expect(fiscalPeriods(YAHOO[ticker]).map(quarterKey).join(" ")).toBe(expected);
  });

  it("dates the older ones by their month only", () => {
    expect(fiscalPeriods(YAHOO.NVDA)[4]).toEqual({ year: 2026, quarter: 3, ended: "2025-10", reported: null });
    expect(fiscalPeriods(YAHOO.ELF)[7]).toMatchObject({ ended: "2024-12" });
  });

  it("has nothing to say without a fiscal quarter", () => {
    expect(fiscalPeriods([])).toEqual([]);
    expect(fiscalPeriods([row("", "2026-09-30", "2026-11-04")])).toEqual([]);
  });

  it("reads and steps back through the keys", () => {
    expect(parseQuarterKey("2027Q2")).toEqual({ year: 2027, quarter: 2 });
    for (const bad of ["2027Q5", "Q2 2027", "2027q2", "1999Q1", ""]) expect(parseQuarterKey(bad)).toBeNull();
    expect(previousQuarter({ year: 2027, quarter: 1 })).toEqual({ year: 2026, quarter: 4 });
  });
});
