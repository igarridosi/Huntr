/**
 * The lines of the Portfolio Evolution chart, as percentages from the day the
 * portfolio's own line starts.
 *
 *   myReturn         What the user's operations made: time-weighted, so money
 *                    going in or out is not counted as a gain or a loss.
 *   currentHoldings  What today's shares would have made, held throughout. It
 *                    needs no purchase dates, and is not the user's return.
 *
 * Neither makes up dates or operations: what is not recorded is left out and
 * reported, for the page to say so.
 */

import type { Closes } from "@/lib/portfolio/correlation";
import type { PortfolioPosition, PortfolioTransaction } from "@/types/portfolio";

/** Daily closes by upper-case ticker. */
export type DailyHistory = Record<string, Closes>;

export interface EvolutionPoint {
  isoDate: string;
  portfolioPct: number;
  /** Null when there are no prices for the benchmark. */
  benchmarkPct: number | null;
}

export interface Evolution {
  /** Empty when there are not two days to draw a line between. */
  points: EvolutionPoint[];
  /** Companies left out for having no price history in the period. */
  missing: string[];
}

type Holding = Pick<PortfolioPosition, "ticker" | "shares">;

const NOTHING: Evolution = { points: [], missing: [] };
const EPSILON = 1e-9;

function toIsoDate(raw: string): string {
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
}

function closesByDate(rows: Closes | undefined): Map<string, number> {
  return new Map((rows ?? []).filter((r) => Number.isFinite(r.close) && r.close > 0).map((r) => [r.date, r.close]));
}

/** The price tables of the tickers that have at least two days, and which do not. */
function readHistory(tickers: Iterable<string>, history: DailyHistory) {
  const closes = new Map<string, Map<string, number>>();
  const missing: string[] = [];
  for (const ticker of new Set(tickers)) {
    const table = closesByDate(history[ticker]);
    if (table.size > 1) closes.set(ticker, table);
    else missing.push(ticker);
  }
  return { closes, missing };
}

/** Every day any of them traded, in order. */
function tradingDays(tables: Iterable<Map<string, number>>): string[] {
  return [...new Set([...tables].flatMap((table) => [...table.keys()]))].sort((a, b) => a.localeCompare(b));
}

/**
 * The benchmark beside the portfolio's line, both at 0 on its first day. If
 * the benchmark did not trade yet, it stays at 0 until it does.
 */
function withBenchmark(line: Array<{ isoDate: string; portfolioPct: number }>, benchmark: Map<string, number>, days: string[]): EvolutionPoint[] {
  if (line.length < 2) return [];
  const carried = new Map<string, number>();
  let last: number | undefined;
  for (const day of days) {
    last = benchmark.get(day) ?? last;
    if (last !== undefined) carried.set(day, last);
  }
  const base = line.map((p) => carried.get(p.isoDate)).find((close) => close !== undefined);
  return line.map((p) => ({
    ...p,
    benchmarkPct: base === undefined ? null : ((carried.get(p.isoDate) ?? base) / base - 1) * 100,
  }));
}

/**
 * Today's shares, unchanged throughout the period. Each day's return counts
 * only the companies with a price both that day and the one before, so one that
 * went public halfway comes in without a jump. On days a company did not
 * trade, its last price stands.
 */
export function currentHoldings(positions: readonly Holding[], history: DailyHistory, benchmark: Closes | undefined): Evolution {
  const shares = new Map<string, number>();
  for (const p of positions) {
    const ticker = p.ticker.toUpperCase();
    if (p.shares > 0) shares.set(ticker, (shares.get(ticker) ?? 0) + p.shares);
  }
  if (shares.size === 0) return NOTHING;

  const { closes, missing } = readHistory(shares.keys(), history);
  const benchmarkCloses = closesByDate(benchmark);
  const days = tradingDays([...closes.values(), benchmarkCloses]);

  const lastClose = new Map<string, number>();
  const line: Array<{ isoDate: string; portfolioPct: number }> = [];
  let growth = 1;
  for (const isoDate of days) {
    let before = 0;
    let now = 0;
    for (const [ticker, table] of closes) {
      const previous = lastClose.get(ticker);
      const close = table.get(isoDate) ?? previous;
      if (close === undefined) continue;
      lastClose.set(ticker, close);
      if (previous === undefined) continue;
      before += shares.get(ticker)! * previous;
      now += shares.get(ticker)! * close;
    }
    if (lastClose.size === 0) continue;
    if (before > 0) growth *= now / before;
    line.push({ isoDate, portfolioPct: (growth - 1) * 100 });
  }

  return { points: withBenchmark(line, benchmarkCloses, days), missing };
}

/**
 * The companies whose recorded operations do not add up to the shares held:
 * pasted in, edited by hand, or removed without a sale.
 */
export function unexplainedShares(positions: readonly Holding[], transactions: readonly PortfolioTransaction[]): string[] {
  const difference = new Map<string, number>();
  const add = (ticker: string, shares: number) => {
    const key = ticker.toUpperCase();
    difference.set(key, (difference.get(key) ?? 0) + shares);
  };
  for (const p of positions) add(p.ticker, p.shares);
  for (const tx of transactions) add(tx.ticker, tx.side === "buy" ? -tx.shares : tx.shares);
  return [...difference].filter(([, shares]) => Math.abs(shares) > 1e-6).map(([ticker]) => ticker);
}

/** The return of the recorded operations, and of nothing else. */
export function myReturn(
  positions: readonly Pick<PortfolioPosition, "added_at">[],
  transactions: readonly PortfolioTransaction[],
  history: DailyHistory,
  benchmark: Closes | undefined,
  /** Start at the first operation, rather than at the first day with prices. */
  sinceStart: boolean
): Evolution {
  if (transactions.length === 0) return NOTHING;

  const events = transactions
    .map((tx) => ({ ...tx, ticker: tx.ticker.toUpperCase(), isoDate: toIsoDate(tx.executed_at) }))
    .filter((tx) => tx.isoDate)
    .sort((a, b) => a.isoDate.localeCompare(b.isoDate) || (a.side === b.side ? 0 : a.side === "buy" ? -1 : 1));

  const { closes, missing } = readHistory(transactions.map((tx) => tx.ticker.toUpperCase()), history);
  const benchmarkCloses = closesByDate(benchmark);
  const allDays = tradingDays([...closes.values(), benchmarkCloses]);
  const start = sinceStart
    ? [...events.map((tx) => tx.isoDate), ...positions.map((p) => toIsoDate(p.added_at)).filter(Boolean)].sort((a, b) => a.localeCompare(b))[0]
    : undefined;
  const later = start ? allDays.filter((d) => d >= start) : allDays;
  const days = later.length >= 2 ? later : allDays;

  const lastClose = new Map<string, number>();
  const held = new Map<string, number>();
  const line: Array<{ isoDate: string; portfolioPct: number }> = [];
  let next = 0;
  let previousValue = 0;
  let growth = 1;

  for (const isoDate of days) {
    let flow = 0;
    for (; next < events.length && events[next].isoDate <= isoDate; next += 1) {
      const tx = events[next];
      // Without prices it can be neither valued nor counted as money in.
      if (!closes.has(tx.ticker)) continue;
      const before = held.get(tx.ticker) ?? 0;
      if (tx.side === "buy") {
        held.set(tx.ticker, before + tx.shares);
        flow += tx.shares * tx.price;
      } else {
        const sold = Math.min(tx.shares, before);
        held.set(tx.ticker, before - sold <= EPSILON ? 0 : before - sold);
        flow -= sold * tx.price;
      }
    }

    let value = 0;
    for (const [ticker, table] of closes) {
      const close = table.get(isoDate) ?? lastClose.get(ticker);
      if (close === undefined) continue;
      lastClose.set(ticker, close);
      value += (held.get(ticker) ?? 0) * close;
    }

    if (line.length === 0 && value <= 0) continue;
    if (line.length > 0 && previousValue > EPSILON) {
      const change = (value - previousValue - flow) / previousValue;
      if (Number.isFinite(change)) growth *= 1 + change;
    }
    previousValue = value;
    line.push({ isoDate, portfolioPct: (growth - 1) * 100 });
  }

  return { points: withBenchmark(line, benchmarkCloses, days), missing };
}
