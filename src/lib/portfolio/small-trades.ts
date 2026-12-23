import type { Convert } from "@/lib/portfolio/prices";
import type { PortfolioPosition, PortfolioTransaction } from "@/types/portfolio";

const SMALL_EUR = 50;

/**
 * Companies already sold in full that never saw an operation of 50 €. They
 * are only kept out of sight in the list: the return still counts them.
 */
export function smallTradeTickers(
  transactions: readonly PortfolioTransaction[],
  positions: readonly Pick<PortfolioPosition, "ticker">[],
  /** Into euros, whatever the page shows. */
  toEuros: Convert
): Set<string> {
  const held = new Set(positions.map((p) => p.ticker.toUpperCase()));
  const largest = new Map<string, number>();
  for (const tx of transactions) {
    const ticker = tx.ticker.toUpperCase();
    if (held.has(ticker)) continue;
    const currency = (tx.total !== undefined ? tx.total_currency : tx.price_currency) ?? "USD";
    // Without a rate it cannot be called small.
    const euros = toEuros(tx.total ?? tx.shares * tx.price, currency, tx.executed_at.slice(0, 10)) ?? Infinity;
    largest.set(ticker, Math.max(largest.get(ticker) ?? 0, euros));
  }
  return new Set([...largest].filter(([, euros]) => euros < SMALL_EUR).map(([ticker]) => ticker));
}
