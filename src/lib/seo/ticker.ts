import type { StockLookup, StockProfile, StockQuote } from "@/types/stock";

/**
 * Whether a ticker's page should answer "not found". Only when both reads
 * say there is no such company: a source that is down says nothing about it,
 * and a 404 then would take a real company out of the search results.
 */
export function isUnknownCompany(profile: StockLookup<StockProfile>, quote: StockLookup<StockQuote>): boolean {
  return profile.status === "missing" && quote.status === "missing";
}
