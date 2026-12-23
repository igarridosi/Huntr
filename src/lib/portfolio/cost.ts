/** What a position cost: in the company's quote currency and, when known, as the user paid it. */

import { rateCurrency } from "@/lib/portfolio/import-lookup";
import { combine } from "@/lib/portfolio/parse-positions";
import { formatQuote } from "@/lib/portfolio/prices";
import { formatCurrency } from "@/lib/utils";
import type { DisplayCurrency, PortfolioPosition } from "@/types/portfolio";

export type Lot = Pick<PortfolioPosition, "shares" | "avg_cost" | "original_cost" | "original_currency">;

/** The original cost of a lot, or no field at all. */
export function originalOf(lot: Pick<Lot, "original_cost" | "original_currency">): Pick<Lot, "original_cost" | "original_currency"> {
  return lot.original_cost !== undefined && lot.original_currency
    ? { original_cost: lot.original_cost, original_currency: lot.original_currency }
    : {};
}

/** The same position without its original cost, for when it no longer holds. */
export function withoutOriginal<T extends Lot>(position: T): Omit<T, "original_cost" | "original_currency"> {
  const { original_cost: _cost, original_currency: _currency, ...rest } = position;
  void _cost;
  void _currency;
  return rest;
}

/** A purchase at a price in the company's quote currency, which is what it was paid in. */
export function quotedLot(shares: number, price: number, quoteCurrency: string | null | undefined): Lot {
  const quote = quoteCurrency ? rateCurrency(quoteCurrency) : null;
  return { shares, avg_cost: price, ...(quote ? { original_cost: price / quote.units, original_currency: quote.code } : {}) };
}

/**
 * A lot added to a position, at the average weighted by shares. The original
 * cost only survives when both have one in the same currency: any other sum
 * would need the exchange rate of a day nobody recorded.
 */
export function addLot<T extends Lot>(held: T, lot: Lot): T {
  const total = combine({ shares: held.shares, price: held.avg_cost }, { shares: lot.shares, price: lot.avg_cost });
  const a = originalOf(held);
  const b = originalOf(lot);
  const original =
    a.original_cost !== undefined && b.original_cost !== undefined && a.original_currency === b.original_currency
      ? {
          original_cost: combine({ shares: held.shares, price: a.original_cost }, { shares: lot.shares, price: b.original_cost }).price,
          original_currency: a.original_currency,
        }
      : {};
  return { ...withoutOriginal(held), shares: total.shares, avg_cost: total.price, ...original } as T;
}

/** The cost per share as it was paid, when that was in the page's currency. */
export function costIn(position: Pick<Lot, "original_cost" | "original_currency">, display: DisplayCurrency): number | null {
  return position.original_cost !== undefined && position.original_currency === display ? position.original_cost : null;
}

export function formatAvgCost(position: Lot, quoteCurrency: string | null | undefined, display: DisplayCurrency): string {
  const paid = costIn(position, display);
  return paid === null ? formatQuote(position.avg_cost, quoteCurrency) : formatCurrency(paid, { currency: display });
}
