import type { FiscalQuarter, TranscriptPeriod } from "@/types/transcript";

/**
 * Fiscal quarters. Alpha Vantage files a call under the company's own fiscal
 * quarter, never the calendar one, and so does everything here.
 */

/** A reported quarter as Yahoo describes it. */
export interface ReportedQuarter {
  /** "2Q2027" */
  fiscal: string;
  /** YYYY-MM-DD */
  ended: string;
  reported: string | null;
}

export const PERIODS_SHOWN = 8;

const indexOf = ({ year, quarter }: FiscalQuarter) => year * 4 + quarter - 1;
const fromIndex = (index: number): FiscalQuarter => ({ year: Math.floor(index / 4), quarter: (index % 4) + 1 });

/** "2027Q2": how Alpha Vantage, the scripts and the summaries write it. */
export const quarterKey = ({ year, quarter }: FiscalQuarter) => `${year}Q${quarter}`;
/** "Q2 2027": how the page writes it. */
export const quarterLabel = ({ year, quarter }: FiscalQuarter) => `Q${quarter} ${year}`;
export const previousQuarter = (period: FiscalQuarter) => fromIndex(indexOf(period) - 1);

export function parseQuarterKey(key: string): FiscalQuarter | null {
  const m = /^(20\d{2})Q([1-4])$/.exec(key);
  return m ? { year: Number(m[1]), quarter: Number(m[2]) } : null;
}

function monthsBefore(yearMonth: string, months: number): string {
  const [y, m] = yearMonth.split("-").map(Number);
  const at = y * 12 + (m - 1) - months;
  return `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}`;
}

/**
 * The last quarters reported, newest first. Yahoo names the fiscal quarter of
 * the last four; the ones before follow from them, since a company's fiscal
 * quarters come one after another.
 */
export function fiscalPeriods(reported: readonly ReportedQuarter[], count = PERIODS_SHOWN): TranscriptPeriod[] {
  const known = new Map<number, ReportedQuarter>();
  for (const row of reported) {
    const m = /^([1-4])Q(20\d{2})$/.exec(row.fiscal);
    if (m) known.set(indexOf({ year: Number(m[2]), quarter: Number(m[1]) }), row);
  }
  if (known.size === 0) return [];
  const latest = Math.max(...known.keys());
  const latestEnd = known.get(latest)!.ended.slice(0, 7);
  return Array.from({ length: count }, (_, back) => {
    const row = known.get(latest - back);
    return {
      ...fromIndex(latest - back),
      ended: row?.ended.slice(0, 7) ?? monthsBefore(latestEnd, back * 3),
      reported: row?.reported ?? null,
    };
  });
}
