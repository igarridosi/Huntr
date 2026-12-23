/** Daily prices and exchange rates, and money from one currency into another. */

import type { Closes } from "@/lib/portfolio/correlation";
import { rateCurrency } from "@/lib/portfolio/import-lookup";
import { formatCurrency } from "@/lib/utils";
import type { DisplayCurrency } from "@/types/portfolio";

/** The most symbols one request to /api/market/closes may ask for. */
export const MAX_CLOSES_SYMBOLS = 50;

/** By upper-case symbol. The currency is Yahoo's: GBp is pence. */
export type PriceHistory = Record<string, { currency: string | null; closes: Closes }>;

export async function fetchCloses(symbols: readonly string[], from: string): Promise<PriceHistory> {
  const blocks: string[][] = [];
  for (let i = 0; i < symbols.length; i += MAX_CLOSES_SYMBOLS) blocks.push(symbols.slice(i, i + MAX_CLOSES_SYMBOLS));
  const answers = await Promise.all(
    blocks.map(async (block): Promise<PriceHistory> => {
      const res = await fetch(`/api/market/closes?symbols=${encodeURIComponent(block.join(","))}&from=${from}`);
      if (!res.ok) throw new Error(`Closes failed: ${res.status}`);
      return res.json();
    })
  );
  return Object.assign({}, ...answers);
}

/** Every rate is kept against the dollar, so any pair is two of them. */
const fxSymbol = (code: string) => `${code}USD=X`;

/** The rates needed to show amounts in these currencies in another one. */
export function fxSymbols(currencies: Iterable<string | null | undefined>, display: DisplayCurrency): string[] {
  const codes = new Set<string>([display]);
  for (const currency of currencies) {
    const code = currency && rateCurrency(currency)?.code;
    if (code) codes.add(code);
  }
  if (codes.size === 1) return [];
  codes.delete("USD");
  return [...codes].sort().map(fxSymbol);
}

/** The value on a day, or on the last day before it. Before the first, the first. */
export function valueOn(closes: Closes, day: string): number | null {
  if (closes.length === 0) return null;
  let low = 0;
  let high = closes.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (closes[middle].date <= day) low = middle + 1;
    else high = middle;
  }
  return closes[Math.max(0, low - 1)].close;
}

/** A price as the market quotes it, pence written as pounds. */
export function formatQuote(price: number, currency: string | null | undefined): string {
  const quote = rateCurrency(currency || "USD");
  return quote ? formatCurrency(price / quote.units, { currency: quote.code }) : `${price.toFixed(2)} ${currency}`;
}

/** An amount in the display currency at that day's rate. Null when there is no rate at all. */
export type Convert = (amount: number, currency: string, day: string) => number | null;

export function converter(display: DisplayCurrency, prices: PriceHistory): Convert {
  const dollars = (code: string, day: string) => (code === "USD" ? 1 : valueOn(prices[fxSymbol(code)]?.closes ?? [], day));
  return (amount, currency, day) => {
    const source = rateCurrency(currency);
    if (!source) return null;
    if (source.code === display) return amount / source.units;
    const from = dollars(source.code, day);
    const to = dollars(display, day);
    return from && to ? ((amount / source.units) * from) / to : null;
  };
}
