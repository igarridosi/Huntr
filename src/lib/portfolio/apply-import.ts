import { addLot, originalOf, withoutOriginal, type Lot } from "@/lib/portfolio/cost";
import type { Portfolio, PortfolioPosition } from "@/types/portfolio";

export type ImportMode = "add" | "replace";

/** A position ready to save: its price already in the company's quote currency. */
export interface ImportedPosition extends Lot {
  ticker: string;
}

/** The held tickers a "replace" would take out. */
export function removedByReplace(held: readonly string[], imported: Iterable<string>): string[] {
  const kept = new Set(imported);
  return held.filter((ticker) => !kept.has(ticker));
}

/**
 * The portfolio with the imported positions in it: added to what is held, or
 * in place of it. Only `positions` changes. An import says what is held, not
 * when it was bought, so no purchases are made up, and the history, the
 * realised gain and the cash stay as they were.
 */
export function applyImport(
  portfolio: Portfolio,
  imported: readonly ImportedPosition[],
  mode: ImportMode,
  now: string
): Portfolio {
  const incoming = new Map<string, Lot>();
  for (const { ticker, ...lot } of imported) {
    const before = incoming.get(ticker);
    incoming.set(ticker, before ? addLot(before, lot) : lot);
  }
  if (incoming.size === 0) return portfolio;

  const positions: PortfolioPosition[] = [];
  for (const held of portfolio.positions) {
    const lot = incoming.get(held.ticker);
    incoming.delete(held.ticker);
    if (!lot) {
      if (mode === "add") positions.push(held);
      continue;
    }
    positions.push(
      mode === "add"
        ? addLot(held, lot)
        : { ...withoutOriginal(held), shares: lot.shares, avg_cost: lot.avg_cost, ...originalOf(lot) }
    );
  }
  for (const [ticker, lot] of incoming) {
    positions.push({ ticker, shares: lot.shares, avg_cost: lot.avg_cost, ...originalOf(lot), added_at: now, notes: "" });
  }
  return { ...portfolio, positions };
}
