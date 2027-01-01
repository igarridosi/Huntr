/**
 * Yahoo's statements, with the holes filled and the filling labelled.
 *
 * Since late 2026 Yahoo no longer returns TotalRevenue, EBITDA, EPS or the
 * weighted average share counts. The mapper read a missing number as 0, so
 * every company appeared to earn nothing per share, and the incomplete
 * answers were cached over the complete ones.
 *
 * What fills a hole, in order:
 *
 *  1. the same period in the entry already cached, when it is the same
 *     figure on the same basis;
 *  2. the company's own filing (SEC XBRL), on today's share basis;
 *  3. the fourth quarter, which no one files: the year less nine months;
 *  4. net income over the shares outstanding at period end - an estimate,
 *     and marked as one.
 *
 * A hole none of these can fill stays a hole. Revenue and EBITDA are not
 * here: they follow from lines Yahoo still sends, and the mapper works them
 * out.
 *
 * Pure: the network calls are in yahoo.ts.
 */

import { detectAdrRatio } from "@/lib/dcf/adr-basis";
import { durationInDays, type RawSECFact } from "@/lib/sec/facts";
import { isReviewedForm } from "@/lib/sec/forms";
import type { FigureSource } from "@/types/financials";
import type { FundamentalsTimeSeriesRow, TimeSeriesFinancialsCache } from "@/types/yahoo";
import { parseTimeSeriesDate } from "./mappers";

type Row = FundamentalsTimeSeriesRow;
type PeriodKind = "annual" | "quarterly";

export interface StockSplit {
  /** ISO date the split took effect. */
  date: string;
  /** New shares per old share. */
  ratio: number;
}

/**
 * Bumped when the filling changes, so an entry written before it is
 * refreshed on its next read instead of when its TTL runs out.
 */
export const COMPLETION_VERSION = 1;

/** The fields the mappers read; the only ones carried over from an older entry. */
const MAPPED_FIELDS = [
  "totalRevenue", "operatingRevenue", "costOfRevenue", "grossProfit", "operatingExpense", "operatingIncome",
  "interestExpense", "interestIncome", "pretaxIncome", "taxProvision", "netIncome", "netIncomeCommonStockholders",
  "basicEPS", "dilutedEPS", "basicAverageShares", "dilutedAverageShares", "EBITDA", "EBIT", "reconciledDepreciation",
  "cashAndCashEquivalents", "cashCashEquivalentsAndShortTermInvestments", "currentAssets", "totalNonCurrentAssets",
  "totalAssets", "currentLiabilities", "longTermDebt", "totalNonCurrentLiabilitiesNetMinorityInterest",
  "totalLiabilitiesNetMinorityInterest", "stockholdersEquity", "retainedEarnings", "ordinarySharesNumber",
  "operatingCashFlow", "capitalExpenditure", "freeCashFlow", "cashDividendsPaid", "repurchaseOfCapitalStock",
  "investingCashFlow", "financingCashFlow", "changesInCash",
] as const;

const DAY_MS = 86_400_000;

const numberIn = (row: Row, field: string): number | null => {
  const v = row[field];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};

const timeOf = (row: Row): number => parseTimeSeriesDate(row.date).getTime();

const sourcesOf = (row: Row): Record<string, FigureSource> =>
  row.filled && typeof row.filled === "object" ? (row.filled as Record<string, FigureSource>) : {};

function fill(row: Row, values: Record<string, number>, source: FigureSource): Row {
  const marks = { ...sourcesOf(row) };
  for (const field of Object.keys(values)) marks[field] = source;
  return { ...row, ...values, filled: marks };
}

const earningsToCommon = (row: Row): number | null =>
  numberIn(row, "netIncomeCommonStockholders") ?? numberIn(row, "netIncome");

/** True when a row has both EPS figures and both share counts. */
export function hasPerShareFigures(row: Row): boolean {
  return (
    numberIn(row, "dilutedEPS") !== null &&
    numberIn(row, "basicEPS") !== null &&
    numberIn(row, "dilutedAverageShares") !== null &&
    numberIn(row, "basicAverageShares") !== null
  );
}

// ─────────────────────────────────────────────────────────
// 1. The entry already cached
// ─────────────────────────────────────────────────────────

const agree = (a: number | null, b: number | null, tolerance: number): boolean =>
  a === null || b === null || Math.abs(a - b) <= tolerance * Math.max(Math.abs(a), Math.abs(b));

/**
 * Whether two readings of a period describe the same accounts. A split since
 * the older one changes the count, a restatement changes the income; either
 * way the older EPS belongs to figures that are no longer on the row.
 */
function sameBasis(fresh: Row, old: Row): boolean {
  return (
    agree(numberIn(fresh, "netIncome"), numberIn(old, "netIncome"), 0.005) &&
    agree(numberIn(fresh, "ordinarySharesNumber"), numberIn(old, "ordinarySharesNumber"), 0.02)
  );
}

function mergeRows(fresh: readonly Row[], old: readonly Row[]): Row[] {
  const NEAR = 20 * DAY_MS;
  const merged = fresh.map((row) => {
    const match = old.find((o) => Math.abs(timeOf(o) - timeOf(row)) <= NEAR);
    if (!match || !sameBasis(row, match)) return row;
    const marks = sourcesOf(match);
    let out = row;
    for (const field of MAPPED_FIELDS) {
      const kept = numberIn(match, field);
      // An estimate is worked out again from today's figures, not kept.
      if (kept === null || numberIn(row, field) !== null || marks[field] === "estimate") continue;
      out = marks[field] ? fill(out, { [field]: kept }, marks[field]) : { ...out, [field]: kept };
    }
    return out;
  });

  // Periods the new answer skips. Those older than its first one have rolled
  // off Yahoo's window, which is normal; an empty answer has no window.
  const first = fresh.length > 0 ? Math.min(...fresh.map(timeOf)) : -Infinity;
  const dropped = old.filter((o) => timeOf(o) > first && !fresh.some((r) => Math.abs(timeOf(r) - timeOf(o)) <= NEAR));
  // After a split the periods kept would be on another share basis.
  const split = fresh.some((r) =>
    old.some((o) => Math.abs(timeOf(o) - timeOf(r)) <= NEAR && !agree(numberIn(r, "ordinarySharesNumber"), numberIn(o, "ordinarySharesNumber"), 0.02))
  );
  return (split ? merged : [...merged, ...dropped]).sort((a, b) => timeOf(a) - timeOf(b));
}

/**
 * A new answer over the one on file, without losing what only the old one
 * has. A new figure always wins over an old one.
 */
export function mergeWithCached(
  fresh: { annual: Row[]; quarterly: Row[] },
  cached: TimeSeriesFinancialsCache | null
): { annual: Row[]; quarterly: Row[] } {
  // Nothing came back at all: that is a failed read, and passing the old
  // entry off as a new one would hide it for a whole TTL.
  if (fresh.annual.length === 0) return fresh;
  const old = cached?.income;
  return {
    annual: mergeRows(fresh.annual, Array.isArray(old?.annual) ? old.annual : []),
    quarterly: mergeRows(fresh.quarterly, Array.isArray(old?.quarterly) ? old.quarterly : []),
  };
}

// ─────────────────────────────────────────────────────────
// 2 and 3. The filings
// ─────────────────────────────────────────────────────────

/** One side (diluted or basic). EPS comes one list per currency it was filed in. */
interface PerShareSide {
  eps: RawSECFact[][];
  shares: RawSECFact[];
}

export interface PerShareFacts {
  diluted: PerShareSide;
  basic: PerShareSide;
}

const unitLists = (concept: unknown): RawSECFact[][] => {
  const units = (concept as { units?: Record<string, unknown> } | undefined)?.units;
  return units && typeof units === "object" ? Object.values(units).filter((rows): rows is RawSECFact[] => Array.isArray(rows)) : [];
};

/**
 * The per-share facts in a companyfacts payload, and nothing else of it: the
 * whole file runs to tens of megabytes. These tags are read live only, so
 * they are not in SEC_CONCEPTS, which mirrors the ingest tables.
 */
export function perShareFacts(facts: Record<string, Record<string, unknown>> | null): PerShareFacts | null {
  const gaap = facts?.["us-gaap"];
  if (!gaap) return null;
  const side = (eps: string, shares: string): PerShareSide => ({
    // A company with losses and no dilution files one figure for both.
    eps: [...unitLists(gaap[eps]), ...unitLists(gaap.EarningsPerShareBasicAndDiluted)],
    shares: [...unitLists(gaap[shares]), ...unitLists(gaap.WeightedAverageNumberOfShareOutstandingBasicAndDiluted)].flat(),
  });
  const out = {
    diluted: side("EarningsPerShareDiluted", "WeightedAverageNumberOfDilutedSharesOutstanding"),
    basic: side("EarningsPerShareBasic", "WeightedAverageNumberOfSharesOutstandingBasic"),
  };
  return out.diluted.eps.length + out.basic.eps.length > 0 ? out : null;
}

interface PerShare {
  eps: number;
  shares: number;
  start: number;
  end: number;
}

const QUARTER: readonly [number, number] = [75, 125];
const NINE_MONTHS: readonly [number, number] = [240, 300];
const YEAR: readonly [number, number] = [340, 380];
/**
 * Yahoo labels a period with a month end. A 52-week year closes days away,
 * and Costco's twelve-week quarters up to three weeks. Periods of one length
 * end at least 75 days apart, so this cannot reach the next one.
 */
const PERIOD_END_SLACK = 25 * DAY_MS;
/** Two filings of one fiscal year start it on the same day, give or take a typo. */
const SAME_START = 10 * DAY_MS;

/**
 * EPS and the count it was worked out on, from one filing - the latest that
 * covers the period, since a later one restates it. The figures are put on
 * today's share basis with the splits that came after that filing; earlier
 * ones are already in it, because a filing restates every period it shows.
 */
function filedPair(
  eps: readonly RawSECFact[],
  shares: readonly RawSECFact[],
  matchesEnd: (end: number) => boolean,
  [min, max]: readonly [number, number],
  splits: readonly StockSplit[]
): PerShare | null {
  const usable = (r: RawSECFact) => {
    const days = durationInDays(r);
    return (
      typeof r.val === "number" && Number.isFinite(r.val) && !!r.accn && !!r.filed && !!r.form && isReviewedForm(r.form) &&
      days >= min && days <= max && matchesEnd(Date.parse(r.end as string))
    );
  };
  const counts = shares.filter((r) => usable(r) && (r.val as number) > 0);
  const latestFirst = eps.filter(usable).sort((a, b) => (b.filed as string).localeCompare(a.filed as string));
  for (const fact of latestFirst) {
    const count = counts.find((c) => c.accn === fact.accn && c.start === fact.start && c.end === fact.end);
    if (!count) continue;
    const factor = splits
      .filter((s) => s.date > (fact.filed as string) && Number.isFinite(s.ratio) && s.ratio > 0)
      .reduce((product, s) => product * s.ratio, 1);
    return {
      eps: (fact.val as number) / factor,
      shares: (count.val as number) * factor,
      start: Date.parse(fact.start as string),
      end: Date.parse(fact.end as string),
    };
  }
  return null;
}

/**
 * Whether a filed pair belongs on a Yahoo row: EPS times shares has to give
 * the row's net income, and the count has to be the order of the row's own.
 * The first refuses another currency (a 20-F files yuan and dollars) or a
 * restated period; the second, another class or a split handled wrongly.
 */
function fits(pair: PerShare, row: Row): boolean {
  const income = earningsToCommon(row);
  const outstanding = numberIn(row, "ordinarySharesNumber");
  if (income === null || !(pair.shares > 0) || outstanding === null || !(outstanding > 0)) return false;
  const ratio = outstanding / pair.shares;
  if (ratio < 0.6 || ratio > 1.67) return false;
  // EPS is filed to the cent, which on a small figure is most of the gap.
  return Math.abs(pair.eps * pair.shares - income) <= 0.1 * Math.abs(income) + 0.01 * pair.shares;
}

/** The fourth quarter: the filed year less the filed nine months. */
function fourthQuarter(year: PerShare, nine: PerShare): PerShare | null {
  if (Math.abs(year.start - nine.start) > SAME_START) return null;
  const yearLength = year.end - year.start;
  const nineLength = nine.end - nine.start;
  const shares = (year.shares * yearLength - nine.shares * nineLength) / (yearLength - nineLength);
  return shares > 0 ? { eps: year.eps - nine.eps, shares, start: nine.end, end: year.end } : null;
}

function sideFor(
  side: PerShareSide,
  row: Row,
  kind: PeriodKind,
  splits: readonly StockSplit[]
): { pair: PerShare; source: FigureSource } | null {
  const end = timeOf(row);
  const atEnd = (t: number) => Math.abs(t - end) <= PERIOD_END_SLACK;
  for (const eps of side.eps) {
    const filed = filedPair(eps, side.shares, atEnd, kind === "annual" ? YEAR : QUARTER, splits);
    if (filed && fits(filed, row)) return { pair: filed, source: "filing" };
    if (filed || kind === "annual") continue;

    const year = filedPair(eps, side.shares, atEnd, YEAR, splits);
    if (!year) continue;
    const quarterBefore = (t: number) => (year.end - t) / DAY_MS >= QUARTER[0] && (year.end - t) / DAY_MS <= QUARTER[1];
    const nine = filedPair(eps, side.shares, quarterBefore, NINE_MONTHS, splits);
    const fourth = nine && fourthQuarter(year, nine);
    if (fourth && fits(fourth, row)) return { pair: fourth, source: "derived" };
  }
  return null;
}

/** EPS and share counts from the filings, on the rows that lack them. */
export function fillFromFilings(rows: readonly Row[], kind: PeriodKind, facts: PerShareFacts | null, splits: readonly StockSplit[]): Row[] {
  if (!facts) return [...rows];
  const sides = [
    [facts.diluted, "dilutedEPS", "dilutedAverageShares"],
    [facts.basic, "basicEPS", "basicAverageShares"],
  ] as const;
  return rows.map((row) => {
    let out = row;
    for (const [side, epsField, sharesField] of sides) {
      const needsEps = numberIn(row, epsField) === null;
      const needsShares = numberIn(row, sharesField) === null;
      if (!needsEps && !needsShares) continue;
      const got = sideFor(side, row, kind, splits);
      if (!got) continue;
      out = fill(
        out,
        {
          // The subtraction leaves binary dust on a figure filed to the cent.
          ...(needsEps ? { [epsField]: Number(got.pair.eps.toFixed(4)) } : {}),
          ...(needsShares ? { [sharesField]: Math.round(got.pair.shares) } : {}),
        },
        got.source
      );
    }
    return out;
  });
}

// ─────────────────────────────────────────────────────────
// 4. The estimate
// ─────────────────────────────────────────────────────────

/**
 * Whether Yahoo's count is the whole company in shares like the ones quoted:
 * it has to match the count the market cap implies, or a multiple a
 * depositary receipt would explain. Berkshire's 1.4 million class A shares
 * against a class B price do not, and an EPS of $46,000 would follow.
 */
export function countIsWholeCompany(rows: readonly Row[], impliedShares: number | null): boolean {
  const latest = [...rows].sort((a, b) => timeOf(b) - timeOf(a)).find((r) => numberIn(r, "ordinarySharesNumber") !== null);
  return !!latest && detectAdrRatio(numberIn(latest, "ordinarySharesNumber"), impliedShares) !== null;
}

/**
 * EPS as net income over the shares outstanding at period end, where nothing
 * better was found. The average counts are left missing: a period-end count
 * is a different figure, and the balance sheet already carries it.
 */
export function estimateEps(rows: readonly Row[]): Row[] {
  return rows.map((row) => {
    const income = earningsToCommon(row);
    const outstanding = numberIn(row, "ordinarySharesNumber");
    if (income === null || outstanding === null || !(outstanding > 0)) return row;
    const eps = income / outstanding;
    const values: Record<string, number> = {};
    if (numberIn(row, "dilutedEPS") === null) values.dilutedEPS = eps;
    if (numberIn(row, "basicEPS") === null) values.basicEPS = eps;
    return Object.keys(values).length > 0 ? fill(row, values, "estimate") : row;
  });
}

// ─────────────────────────────────────────────────────────
// Buybacks
// ─────────────────────────────────────────────────────────

/** No company retires a fifth of its shares in a year through buybacks. */
const MAX_PLAUSIBLE_BUYBACK = 0.2;

/**
 * Fall in the share count over the last fiscal year, as a fraction; null when
 * the counts are not there. Average diluted shares when every year has them,
 * period-end shares otherwise - one or the other for the whole series, since
 * the gap between the two would read as a buyback.
 *
 * Three fiscal years at least: in the year of an IPO or a share-class
 * conversion the count swings for reasons that have nothing to do with
 * buybacks (FIG and CRCL read as 30% "buybacks"). A drop past the cap is a
 * data error or a restructuring (TRV read 99%) and counts as none.
 */
export function buybackFraction(rows: readonly Row[]): number | null {
  const ordered = rows.filter((r) => timeOf(r) > 0).sort((a, b) => timeOf(a) - timeOf(b));
  const series = (field: string) => ordered.map((r) => numberIn(r, field)).filter((v): v is number => v !== null && v > 0);
  const average = series("dilutedAverageShares");
  const outstanding = series("ordinarySharesNumber");
  const counts = average.length > 0 && average.length >= outstanding.length ? average : outstanding;
  if (counts.length === 0) return null;
  if (counts.length < 3) return 0;
  const previous = counts[counts.length - 2];
  const fraction = (previous - counts[counts.length - 1]) / previous;
  return fraction > MAX_PLAUSIBLE_BUYBACK ? 0 : fraction;
}
