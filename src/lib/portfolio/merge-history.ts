/**
 * A broker's history put into a portfolio. The positions are what the user
 * says they hold and do not change; what the operations do not explain was
 * already there when the history begins.
 */

import type { BrokerHistory } from "@/lib/portfolio/broker-history";
import type { AppliedSplit, OpeningPosition, Portfolio, PortfolioTransaction } from "@/types/portfolio";

/** Below this, a difference in shares is rounding. */
export const SHARE_TOLERANCE = 1e-6;

export interface MergedHistory {
  /** The portfolio to save. The same one when `impossible` is not empty. */
  portfolio: Portfolio;
  added: number;
  /** Operations of the file that were saved already. */
  known: number;
  /** Operations entered by hand that turned out to be in the file. */
  replaced: number;
  /** Operations entered by hand that stay beside the file's. */
  kept: number;
  opening: OpeningPosition[];
  /** Companies that would have started with fewer than no shares. */
  impossible: Array<{ ticker: string; shares: number }>;
  /**
   * Companies whose opening shares are not those of the last import, over the
   * same period: a sign that the positions are behind the file.
   */
  changed: string[];
}

const day = (iso: string) => iso.slice(0, 10);

/** `ticker` by ISIN. An ISIN without one keeps its operations under the ISIN itself. */
export function mergeHistory(portfolio: Portfolio, history: BrokerHistory, tickers: Readonly<Record<string, string | null>>): MergedHistory {
  const isinTickers = { ...portfolio.isin_tickers };
  for (const [isin, ticker] of Object.entries(tickers)) isinTickers[isin] = ticker || isin;

  const appliedBefore = portfolio.applied_splits ?? [];
  const appliedIds = new Set(appliedBefore.map((s) => s.id));
  const newSplits: AppliedSplit[] = history.splits
    .filter((s) => !appliedIds.has(s.id))
    .map((s) => ({ id: s.id, isin: s.isin, ratio: s.ratio, executed_at: s.executedAt }));
  const allSplits = [...appliedBefore, ...newSplits];

  /** Prices come adjusted for splits, so the shares bought before one have to be too. */
  const adjust = (tx: PortfolioTransaction, splits: readonly AppliedSplit[]): PortfolioTransaction => {
    const factor = splits.reduce((f, s) => (s.isin === tx.isin && tx.executed_at < s.executed_at ? f * s.ratio : f), 1);
    return factor === 1 ? tx : { ...tx, shares: tx.shares * factor, price: tx.price / factor };
  };

  const before = portfolio.transaction_history;
  const imported = before
    .filter((tx) => tx.external_id)
    .map((tx) => adjust({ ...tx, ticker: (tx.isin && isinTickers[tx.isin]) || tx.ticker }, newSplits));
  const importedIds = new Set(imported.map((tx) => tx.external_id));
  const incoming = history.trades
    .filter((t) => !importedIds.has(t.id))
    .map((t) => ({
      brokerTicker: t.brokerTicker,
      rawShares: t.shares,
      tx: adjust(
        {
          id: `import-${t.id}`,
          external_id: t.id,
          ticker: isinTickers[t.isin] ?? t.isin,
          isin: t.isin,
          name: t.name,
          side: t.side,
          shares: t.shares,
          price: t.price,
          price_currency: t.priceCurrency,
          total: t.total,
          total_currency: t.totalCurrency,
          executed_at: t.executedAt,
          realized_gain_loss: t.realized,
          realized_currency: t.realizedCurrency,
        },
        allSplits
      ),
    }));

  // The same operation, entered by hand or by the old importer, counts once.
  const unmatched = new Set(incoming);
  let dropped = 0;
  const manual = before.filter((tx) => {
    if (tx.external_id) return false;
    const twin = [...unmatched].find(
      (i) =>
        i.tx.side === tx.side &&
        day(i.tx.executed_at) === day(tx.executed_at) &&
        (i.tx.ticker === tx.ticker || i.brokerTicker === tx.ticker) &&
        [i.tx.shares, i.rawShares].some((shares) => Math.abs(shares - tx.shares) <= SHARE_TOLERANCE)
    );
    if (!twin) return true;
    unmatched.delete(twin);
    dropped += tx.realized_gain_loss;
    return false;
  });

  const transactions = [...manual, ...imported, ...incoming.map((i) => i.tx)].sort((a, b) => a.executed_at.localeCompare(b.executed_at));

  const start = [history.from, ...transactions.map((tx) => day(tx.executed_at)), ...(portfolio.opening_positions ?? []).map((o) => o.date)]
    .filter(Boolean)
    .sort()[0];
  const shares = new Map<string, number>();
  const add = (ticker: string, n: number) => shares.set(ticker, (shares.get(ticker) ?? 0) + n);
  for (const p of portfolio.positions) add(p.ticker, p.shares);
  for (const tx of transactions) add(tx.ticker, tx.side === "buy" ? -tx.shares : tx.shares);

  const opening = [...shares]
    .filter(([, n]) => n > SHARE_TOLERANCE)
    .map(([ticker, n]) => ({ ticker, shares: n, date: start }));
  const past = portfolio.opening_positions ?? [];
  const openingBefore = new Map(past.map((o) => [o.ticker, o.shares]));
  for (const s of newSplits) {
    const ticker = isinTickers[s.isin];
    const n = openingBefore.get(ticker);
    if (n !== undefined) openingBefore.set(ticker, n * s.ratio);
  }
  const openingNow = new Map(opening.map((o) => [o.ticker, o.shares]));
  const changed =
    past[0]?.date === start
      ? [...new Set([...openingBefore.keys(), ...openingNow.keys()])].filter(
          (t) => Math.abs((openingNow.get(t) ?? 0) - (openingBefore.get(t) ?? 0)) > SHARE_TOLERANCE
        )
      : [];
  const impossible = [...shares].filter(([, n]) => n < -SHARE_TOLERANCE).map(([ticker, n]) => ({ ticker, shares: n }));

  return {
    portfolio:
      impossible.length > 0
        ? portfolio
        : {
            ...portfolio,
            transaction_history: transactions,
            realized_gain_loss: portfolio.realized_gain_loss - dropped,
            opening_positions: opening,
            applied_splits: allSplits,
            isin_tickers: isinTickers,
          },
    added: incoming.length,
    known: history.trades.length - incoming.length,
    replaced: before.length - imported.length - manual.length,
    kept: manual.length,
    opening,
    impossible,
    changed,
  };
}
