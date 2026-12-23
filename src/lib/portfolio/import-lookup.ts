/**
 * What a pasted portfolio needs from the market before it can be saved: which
 * company each symbol is, and its price currency for converting the cost.
 */

import { fetchStockSnapshots, MarketDataUnavailableError } from "@/lib/stock-snapshots";
import type { StockSnapshot } from "@/types/stock";

export type CompanyMatch =
  /** `ticker` is the one to save: BRK.B is found as BRK-B. */
  | { status: "found"; ticker: string; name: string; currency: string | null }
  | { status: "missing" }
  /** It could not be asked about, which says nothing about the company. */
  | { status: "unavailable" };

/**
 * BRK.B, but not VOD.L: a single letter after the dot is a share class, unless
 * it is one of Yahoo's one-letter exchanges (Frankfurt, London, Tokyo, TSXV).
 */
const SHARE_CLASS_RE = /^([A-Z]{1,5})\.([A-EG-KM-SUW-Z])$/;

/**
 * For some symbols it does not trade (BRK.B, MOG.A) Yahoo answers with an
 * empty record instead of "not found": the symbol as its own name, no
 * exchange and no price.
 */
function isEmptyRecord(ticker: string, { profile, quote }: StockSnapshot): boolean {
  return profile?.name === ticker && profile.exchange === "Unknown" && !quote?.currency;
}

function toMatch(ticker: string, snapshot: StockSnapshot | undefined): CompanyMatch {
  if (!snapshot || snapshot.unavailable) return { status: "unavailable" };
  if (!snapshot.profile || isEmptyRecord(ticker, snapshot)) return { status: "missing" };
  return {
    status: "found",
    ticker,
    name: snapshot.profile.name || ticker,
    // Not the profile's: that one says USD when Yahoo gave none.
    currency: snapshot.quote?.currency?.trim() || null,
  };
}

/**
 * Every symbol as written first; only the ones that do not exist and look like
 * a share class are tried with a dash. Throws `MarketDataUnavailableError`
 * when nothing could be asked at all.
 */
export async function lookUpCompanies(tickers: readonly string[]): Promise<Record<string, CompanyMatch>> {
  if (tickers.length === 0) return {};
  const snapshots = await fetchStockSnapshots(tickers);
  const matches: Record<string, CompanyMatch> = {};
  for (const ticker of tickers) matches[ticker] = toMatch(ticker, snapshots[ticker]);

  const dashed = new Map<string, string>();
  for (const ticker of tickers) {
    if (matches[ticker].status === "missing" && SHARE_CLASS_RE.test(ticker)) {
      dashed.set(ticker, ticker.replace(".", "-"));
    }
  }
  if (dashed.size > 0) {
    let second: Record<string, StockSnapshot> = {};
    try {
      second = await fetchStockSnapshots([...dashed.values()]);
    } catch (error) {
      // The others are still good; these are left as not asked about.
      if (!(error instanceof MarketDataUnavailableError)) throw error;
    }
    for (const [ticker, dash] of dashed) matches[ticker] = toMatch(dash, second[dash]);
  }
  return matches;
}

/** Currencies Yahoo quotes in hundredths. Case matters: GBp is pence, GBP pounds. */
const HUNDREDTHS: Record<string, string> = { GBp: "GBP", GBX: "GBP", ZAc: "ZAR", ZAC: "ZAR", ILA: "ILS" };

/** The currency an exchange rate exists for, and how many quote units make one. */
export function rateCurrency(quoteCurrency: string): { code: string; units: number } | null {
  const major = HUNDREDTHS[quoteCurrency];
  if (major) return { code: major, units: 100 };
  return /^[A-Z]{3}$/.test(quoteCurrency) ? { code: quoteCurrency, units: 1 } : null;
}

/** Quote units per unit of `from`, by quote currency. Null when there is no rate. */
export type Rates = Record<string, number | null>;

const pair = (from: string, to: string) => `${from}/${to}`;

/** One request per currency pair, however many companies share it. A rate that fails is null, never 1. */
export async function fetchRates(from: string, quoteCurrencies: Iterable<string>): Promise<Rates> {
  const codes = new Set<string>();
  for (const currency of quoteCurrencies) {
    const code = rateCurrency(currency)?.code;
    if (code && code !== from) codes.add(code);
  }
  const entries = await Promise.all(
    [...codes].map(async (to): Promise<[string, number | null]> => {
      try {
        const res = await fetch(`/api/market/fx?from=${from}&to=${to}`);
        const rate: unknown = res.ok ? (await res.json()).rate : null;
        return [pair(from, to), typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : null];
      } catch {
        return [pair(from, to), null];
      }
    })
  );
  return Object.fromEntries(entries);
}

/** How many units of the company's quote currency one unit of `from` is. Null when unknown. */
export function rateTo(from: string, quoteCurrency: string, rates: Rates): number | null {
  const target = rateCurrency(quoteCurrency);
  if (!target) return null;
  const rate = target.code === from ? 1 : rates[pair(from, target.code)];
  return rate ? rate * target.units : null;
}
