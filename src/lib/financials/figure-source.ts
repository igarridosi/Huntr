/**
 * How a statement line was obtained, for the screens that show it. A line
 * without a source is as the vendor reported it.
 */

import type { FigureSource, FillableLine, FinancialPeriod, IncomeStatement } from "@/types/financials";

export const sourceOf = (row: FinancialPeriod, line: string): FigureSource | undefined =>
  (row as Partial<IncomeStatement>).sources?.[line as FillableLine];

export const isEstimated = (row: FinancialPeriod, line: FillableLine): boolean => sourceOf(row, line) === "estimate";

/** EPS as the company reported it, diluted first; null when all there is is an estimate (or a 0, which is how some vendors send a gap). */
export function reportedEps(row: IncomeStatement): number | null {
  for (const line of ["eps_diluted", "eps_basic"] as const) {
    const value = row[line];
    if (typeof value === "number" && Number.isFinite(value) && value !== 0 && !isEstimated(row, line)) return value;
  }
  return null;
}

const NOTES: Record<FigureSource, string> = {
  estimate: "~ Estimate: net income over the shares outstanding at period end, not a reported figure.",
  operating: "* Operating revenue. Total revenue was not available and can be different, mostly for banks and insurers.",
  derived: "† Fourth quarter worked out from SEC filings: the full year less the first nine months.",
  filing: "EPS or average share counts taken from the company's SEC filings.",
  computed: "Worked out from reported lines: EBITDA is EBIT plus depreciation and amortization; revenue is gross profit plus cost of revenue.",
};

/** The mark a figure carries in a table; none for one that is as good as reported. */
export const SOURCE_MARK: Partial<Record<FigureSource, string>> = { estimate: "~", operating: "*", derived: "†" };

/** One sentence per kind of source present in the rows, the least certain first. */
export function sourceNotes(rows: readonly FinancialPeriod[]): string[] {
  const present = new Set(rows.flatMap((row) => Object.values((row as Partial<IncomeStatement>).sources ?? {})));
  return (Object.keys(NOTES) as FigureSource[]).filter((source) => present.has(source)).map((source) => NOTES[source]);
}
