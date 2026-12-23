/**
 * The lines of the Portfolio Evolution chart, as percentages from the day the
 * portfolio's own line starts, in the currency the user has chosen.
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
import { SHARE_TOLERANCE } from "@/lib/portfolio/merge-history";
import type { Convert, PriceHistory } from "@/lib/portfolio/prices";
import type { OpeningPosition, PortfolioPosition, PortfolioTransaction } from "@/types/portfolio";

export interface EvolutionPoint {
  isoDate: string;
  portfolioPct: number;
  /** Null when there are no prices for the benchmark. */
  benchmarkPct: number | null;
}

export interface LateStart {
  ticker: string;
  firstClose: string;
  /** Every price used until then is what the user paid, and not a sale's or a later one. */
  atPurchasePrice: boolean;
}

export interface Evolution {
  /** Empty when there are not two days to draw a line between. */
  points: EvolutionPoint[];
  /** Money made in the period. Null in `currentHoldings`, where none was. */
  gain: number | null;
  /** Companies left out: no price to go by. */
  missing: string[];
  /** Companies valued for over a week at an old price, for want of a newer one. */
  stale: string[];
  /** Companies held for over a week before their first close, valued at another price until then. */
  lateStart: LateStart[];
  /** Currencies without an exchange rate, whose companies are left out too. */
  noRate: string[];
}

export interface EvolutionInput {
  prices: PriceHistory;
  benchmark: string;
  convert: Convert;
  /** The line starts on the last trading day up to here. Null: as early as it can. */
  from: string | null;
}

type Holding = Pick<PortfolioPosition, "ticker" | "shares">;
type Line = Array<{ isoDate: string; portfolioPct: number }>;

const EPSILON = 1e-9;
const STALE_DAYS = 7;
/** Nothing to draw and nothing to say. */
export const NO_EVOLUTION: Evolution = { points: [], gain: null, missing: [], stale: [], lateStart: [], noRate: [] };
const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

function closesByDate(rows: Closes | undefined): Map<string, number> {
  return new Map((rows ?? []).filter((r) => Number.isFinite(r.close) && r.close > 0).map((r) => [r.date, r.close]));
}

/** The price tables of the tickers that have at least two days, and which do not. */
function readHistory(tickers: Iterable<string>, prices: PriceHistory) {
  const closes = new Map<string, Map<string, number>>();
  const missing: string[] = [];
  for (const ticker of new Set(tickers)) {
    const table = closesByDate(prices[ticker]?.closes);
    if (table.size > 1) closes.set(ticker, table);
    else missing.push(ticker);
  }
  return { closes, missing };
}

/** Every day any of them traded, in order. */
function tradingDays(tables: Iterable<Map<string, number>>): string[] {
  return [...new Set([...tables].flatMap((table) => [...table.keys()]))].sort((a, b) => a.localeCompare(b));
}

/** The day the period is measured from: its last close before it begins. */
function firstDay(days: readonly string[], from: string | null): string {
  return (from && days.findLast((d) => d <= from)) || days[0] || "";
}

/**
 * The benchmark beside the portfolio's line, starting on its first day. If
 * the benchmark did not trade yet, it stays at 0 until it does.
 */
function withBenchmark(line: Line, { prices, benchmark, convert }: EvolutionInput, days: string[]): EvolutionPoint[] {
  if (line.length < 2) return [];
  const closes = closesByDate(prices[benchmark]?.closes);
  const currency = prices[benchmark]?.currency ?? "USD";
  const carried = new Map<string, number>();
  let last: number | undefined;
  for (const day of days) {
    last = closes.get(day) ?? last;
    const value = last === undefined ? null : convert(last, currency, day);
    if (value !== null) carried.set(day, value);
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
export function currentHoldings(positions: readonly Holding[], input: EvolutionInput): Evolution {
  const { prices, benchmark, convert, from } = input;
  const shares = new Map<string, number>();
  for (const p of positions) {
    const ticker = p.ticker.toUpperCase();
    if (p.shares > 0) shares.set(ticker, (shares.get(ticker) ?? 0) + p.shares);
  }
  if (shares.size === 0) return NO_EVOLUTION;

  const { closes, missing } = readHistory(shares.keys(), prices);
  const days = tradingDays([...closes.values(), closesByDate(prices[benchmark]?.closes)]);
  const start = firstDay(days, from);
  const noRate = new Set<string>();

  const lastClose = new Map<string, number>();
  const lastValue = new Map<string, number>();
  const line: Line = [];
  let growth = 1;
  for (const isoDate of days) {
    let before = 0;
    let now = 0;
    for (const [ticker, table] of closes) {
      const close = table.get(isoDate) ?? lastClose.get(ticker);
      if (close === undefined) continue;
      lastClose.set(ticker, close);
      const currency = prices[ticker].currency ?? "USD";
      const value = convert(shares.get(ticker)! * close, currency, isoDate);
      if (value === null) {
        noRate.add(currency);
        continue;
      }
      const previous = lastValue.get(ticker);
      lastValue.set(ticker, value);
      if (previous === undefined) continue;
      before += previous;
      now += value;
    }
    if (isoDate < start || lastValue.size === 0) continue;
    if (line.length > 0 && before > 0) growth *= now / before;
    line.push({ isoDate, portfolioPct: (growth - 1) * 100 });
  }

  return { points: withBenchmark(line, input, days), gain: null, missing, stale: [], lateStart: [], noRate: [...noRate] };
}

/**
 * The companies whose recorded operations and opening shares do not add up to
 * the shares held: pasted in, edited by hand, or removed without a sale.
 */
export function unexplainedShares(
  positions: readonly Holding[],
  transactions: readonly PortfolioTransaction[],
  opening: readonly OpeningPosition[] = []
): string[] {
  const difference = new Map<string, number>();
  const add = (ticker: string, shares: number) => {
    const key = ticker.toUpperCase();
    difference.set(key, (difference.get(key) ?? 0) + shares);
  };
  for (const p of positions) add(p.ticker, p.shares);
  for (const o of opening) add(o.ticker, -o.shares);
  for (const tx of transactions) add(tx.ticker, tx.side === "buy" ? -tx.shares : tx.shares);
  return [...difference].filter(([, shares]) => Math.abs(shares) > SHARE_TOLERANCE).map(([ticker]) => ticker);
}

const dayOf = (raw: string) => {
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
};

/** The companies that count in a period: held when it starts, or traded since. */
export function tickersSince(
  transactions: readonly PortfolioTransaction[],
  opening: readonly OpeningPosition[],
  from: string | null
): string[] {
  const held = new Map<string, number>();
  const counted = new Set<string>();
  const add = (ticker: string, shares: number) => held.set(ticker, (held.get(ticker) ?? 0) + shares);
  for (const o of opening) add(o.ticker.toUpperCase(), o.shares);
  // A week's margin: the period is measured from the last close before it.
  const cut = from && new Date(Date.parse(from) - 7 * 86_400_000).toISOString().slice(0, 10);
  for (const tx of transactions) {
    const ticker = tx.ticker.toUpperCase();
    if (!cut || dayOf(tx.executed_at) >= cut) counted.add(ticker);
    else add(ticker, tx.side === "buy" ? tx.shares : -tx.shares);
  }
  for (const [ticker, shares] of held) if (shares > SHARE_TOLERANCE) counted.add(ticker);
  return [...counted];
}

/**
 * The return of the recorded operations, and of nothing else.
 *
 * Money in counts as capital from the day it goes in, so each day's return is
 * (value at the close + sales) / (value at the previous close + purchases).
 * Opening shares go in at the market price of their day, which is no gain.
 */
export function myReturn(
  transactions: readonly PortfolioTransaction[],
  opening: readonly OpeningPosition[],
  input: EvolutionInput
): Evolution {
  const { prices, benchmark, convert, from } = input;
  if (transactions.length === 0) return NO_EVOLUTION;

  let events = transactions
    .map((tx) => ({ ...tx, ticker: tx.ticker.toUpperCase(), isoDate: dayOf(tx.executed_at) }))
    .filter((tx) => tx.isoDate)
    .sort((a, b) => a.isoDate.localeCompare(b.isoDate) || (a.side === b.side ? 0 : a.side === "buy" ? -1 : 1));
  let openings = opening.map((o) => ({ ...o, ticker: o.ticker.toUpperCase() })).sort((a, b) => a.date.localeCompare(b.date));

  // Without a rate a company goes out whole, money included: paid for but
  // worth nothing, it would read as having lost everything.
  const currencyOf = (ticker: string) => prices[ticker]?.currency ?? "USD";
  const noRate = new Set<string>();
  const unconverted = new Set<string>();
  const needsRate = (ticker: string, currency: string, day: string) => {
    if (convert(1, currency, day) !== null) return;
    noRate.add(currency);
    unconverted.add(ticker);
  };
  for (const o of openings) needsRate(o.ticker, currencyOf(o.ticker), o.date);
  for (const tx of events) {
    needsRate(tx.ticker, currencyOf(tx.ticker), tx.isoDate);
    needsRate(tx.ticker, tx.price_currency ?? currencyOf(tx.ticker), tx.isoDate);
    if (tx.total !== undefined && tx.total_currency) needsRate(tx.ticker, tx.total_currency, tx.isoDate);
  }
  events = events.filter((tx) => !unconverted.has(tx.ticker));
  openings = openings.filter((o) => !unconverted.has(o.ticker));

  const { closes } = readHistory([...events, ...openings].map((x) => x.ticker), prices);
  const began = [events[0]?.isoDate, openings[0]?.date].filter(Boolean).sort()[0] ?? "";
  const days = tradingDays([...closes.values(), closesByDate(prices[benchmark]?.closes)]).filter((d) => d >= began);
  const start = firstDay(days, from);

  const missing = new Set<string>();
  const stale = new Set<string>();
  const firstClose = new Map([...closes].map(([ticker, table]) => [ticker, [...table.keys()].sort()[0]]));
  const beforeFirstClose = new Map<string, { bought: boolean; old: boolean }>();
  /** The last known price: a close or, without one, what was paid in an operation. */
  const known = new Map<string, { price: number; currency: string; day: string; bought?: boolean }>();
  /** For opening shares without a close on their day: the first price that comes after it. */
  const firstPrice = (ticker: string) => {
    const close = closes.get(ticker)?.entries().next().value;
    const trade = events.find((tx) => tx.ticker === ticker && tx.price > 0);
    if (close && !(trade && trade.isoDate < close[0])) return { price: close[1], currency: currencyOf(ticker) };
    return trade ? { price: trade.price, currency: trade.price_currency ?? currencyOf(ticker) } : null;
  };

  // Given for nothing and gone for nothing (warrants that expired): no price is
  // missed, because there was never any money in them.
  const worthless = new Set(events.map((tx) => tx.ticker));
  const left = new Map<string, number>();
  for (const o of openings) worthless.delete(o.ticker);
  for (const tx of events) {
    if (tx.price > 0 || (tx.total ?? 0) > 0) worthless.delete(tx.ticker);
    left.set(tx.ticker, (left.get(tx.ticker) ?? 0) + (tx.side === "buy" ? tx.shares : -tx.shares));
  }
  for (const [ticker, shares] of left) if (Math.abs(shares) > SHARE_TOLERANCE) worthless.delete(ticker);

  const held = new Map<string, number>();
  const line: Line = [];
  let nextEvent = 0;
  let nextOpening = 0;
  let previousValue = 0;
  let growth = 1;
  let gain = 0;

  for (const isoDate of days) {
    let moneyIn = 0;
    let moneyOut = 0;

    for (const [ticker, table] of closes) {
      const close = table.get(isoDate);
      if (close !== undefined) known.set(ticker, { price: close, currency: currencyOf(ticker), day: isoDate });
    }

    for (; nextOpening < openings.length && openings[nextOpening].date <= isoDate; nextOpening += 1) {
      const { ticker, shares } = openings[nextOpening];
      if (!known.has(ticker)) {
        const later = firstPrice(ticker);
        // Dated long before, so that the page says it is not that day's price.
        if (later) known.set(ticker, { ...later, day: "1970-01-01" });
      }
      const price = known.get(ticker);
      const cost = price ? convert(shares * price.price, price.currency, isoDate) : null;
      held.set(ticker, (held.get(ticker) ?? 0) + shares);
      moneyIn += cost ?? 0;
    }

    for (; nextEvent < events.length && events[nextEvent].isoDate <= isoDate; nextEvent += 1) {
      const tx = events[nextEvent];
      const currency = tx.price_currency ?? currencyOf(tx.ticker);
      const last = known.get(tx.ticker);
      if (tx.price > 0 && (!last || last.day < tx.isoDate)) {
        known.set(tx.ticker, { price: tx.price, currency, day: tx.isoDate, bought: tx.side === "buy" });
      }

      const before = held.get(tx.ticker) ?? 0;
      const shares = tx.side === "buy" ? tx.shares : Math.min(tx.shares, before);
      const after = tx.side === "buy" ? before + shares : before - shares;
      held.set(tx.ticker, after <= EPSILON ? 0 : after);
      const paid = tx.total !== undefined ? tx.total * (shares / tx.shares) : shares * tx.price;
      const amount = convert(paid, tx.total !== undefined ? (tx.total_currency ?? currency) : currency, tx.isoDate) ?? 0;
      if (tx.side === "buy") moneyIn += amount;
      else moneyOut += amount;
    }

    let value = 0;
    for (const [ticker, shares] of held) {
      if (shares <= EPSILON) continue;
      const price = known.get(ticker);
      if (!price) {
        if (isoDate >= start && !worthless.has(ticker)) missing.add(ticker);
        continue;
      }
      if (isoDate >= start) {
        const old = daysBetween(price.day, isoDate) > STALE_DAYS;
        if (isoDate < (firstClose.get(ticker) ?? "")) {
          const so = beforeFirstClose.get(ticker);
          beforeFirstClose.set(ticker, { bought: price.bought === true && so?.bought !== false, old: old || so?.old === true });
        } else if (old) stale.add(ticker);
      }
      value += convert(shares * price.price, price.currency, isoDate) ?? 0;
    }

    const capital = previousValue + moneyIn;
    const wasEmpty = line.length === 0 && previousValue <= EPSILON;
    previousValue = value;
    if (isoDate < start || (line.length === 0 && capital <= EPSILON && value <= EPSILON)) continue;
    // The first day only sets the starting point, unless the portfolio begins on it.
    if ((line.length > 0 || wasEmpty) && capital > EPSILON) {
      growth *= (value + moneyOut) / capital;
      gain += value + moneyOut - capital;
    }
    line.push({ isoDate, portfolioPct: (growth - 1) * 100 });
  }

  return {
    points: withBenchmark(line, input, days),
    gain: line.length < 2 ? null : gain,
    missing: [...missing],
    stale: [...stale],
    lateStart: [...beforeFirstClose]
      .filter(([, { old }]) => old)
      .map(([ticker, { bought }]) => ({ ticker, firstClose: firstClose.get(ticker)!, atPurchasePrice: bought })),
    noRate: [...noRate],
  };
}
