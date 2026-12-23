/**
 * Which Yahoo listing each company of a broker's history is. The ISIN says
 * it; the broker's ticker only suggests it, and never on its own: BRYN is
 * Berkshire Hathaway at the broker and another company at Yahoo.
 */

import { lookUpCompanies, type CompanyMatch } from "@/lib/portfolio/import-lookup";
import { MarketDataUnavailableError } from "@/lib/stock-snapshots";
import type { BrokerTrade } from "@/lib/portfolio/broker-history";

export interface Listing {
  symbol: string;
  name: string;
}

export interface BrokerCompany {
  isin: string;
  name: string;
  brokerTickers: string[];
}

export const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
export const TICKER_RE = /^[A-Z0-9.\-^]{1,12}$/;
/** The most ISINs one request may ask for. */
export const MAX_ISINS = 40;

/** One entry per ISIN, however many tickers the broker has used for it. */
export function brokerCompanies(trades: readonly BrokerTrade[]): BrokerCompany[] {
  const companies = new Map<string, BrokerCompany>();
  for (const { isin, name, brokerTicker } of trades) {
    const company = companies.get(isin) ?? { isin, name, brokerTickers: [] };
    if (brokerTicker && !company.brokerTickers.includes(brokerTicker)) company.brokerTickers.push(brokerTicker);
    companies.set(isin, company);
  }
  return [...companies.values()];
}

const FILLER = new Set(
  "the inc incorporated corp corporation co company ltd limited plc sa nv ag se asa ab spa holding holdings group adr ads class a b c common stock shares".split(" ")
);

function nameWords(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[.']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((word) => word && !FILLER.has(word))
    .join(" ");
}

/** The same words once the legal form is left out: "On" is not "ON Semiconductor". */
export function isSameName(a: string, b: string): boolean {
  const words = nameWords(a);
  return words !== "" && words === nameWords(b);
}

/** "(Class B)", "(Preferred)": the name alone cannot tell it from its sister share. */
const isShareClass = (name: string) => /\((class|preferred|series)\b/i.test(name);

export function chooseTicker(
  company: BrokerCompany,
  {
    saved,
    listings,
    held,
    broker,
  }: {
    saved?: string;
    /** What the ISIN search found, best first. */
    listings: readonly Listing[];
    /** The companies in the portfolio now, by ticker. */
    held: ReadonlyMap<string, string>;
    /** What the broker's own tickers are at Yahoo. */
    broker: Readonly<Record<string, CompanyMatch>>;
  }
): string | null {
  if (saved) return saved;
  const isHeld = listings.find((l) => held.has(l.symbol));
  if (isHeld) return isHeld.symbol;
  if (!isShareClass(company.name)) {
    // Another listing of the same company: ASML in dollars, not ASML.AS. Only
    // the broker's name counts: Yahoo gives a warrant the name of its company.
    const sameName = [...held].filter(([, name]) => isSameName(name, company.name));
    if (sameName.length === 1) return sameName[0][0];
  }
  if (listings.length > 0) return listings[0].symbol;
  for (const ticker of company.brokerTickers) {
    const match = broker[ticker];
    if (match?.status === "found" && isSameName(match.name, company.name)) return match.ticker;
  }
  return null;
}

async function searchIsins(isins: readonly string[]): Promise<Record<string, Listing[]>> {
  const blocks: string[][] = [];
  for (let i = 0; i < isins.length; i += MAX_ISINS) blocks.push(isins.slice(i, i + MAX_ISINS));
  const answers = await Promise.all(
    blocks.map(async (block): Promise<Record<string, Listing[]>> => {
      try {
        const res = await fetch(`/api/market/isin?isins=${block.join(",")}`);
        if (res.ok) return await res.json();
      } catch (error) {
        throw new MarketDataUnavailableError("ISIN search failed", { cause: error });
      }
      throw new MarketDataUnavailableError("ISIN search failed");
    })
  );
  return Object.assign({}, ...answers);
}

/** The ticker for each ISIN, null where the user has to choose. */
export async function identifyCompanies(
  companies: readonly BrokerCompany[],
  heldTickers: readonly string[],
  saved: Readonly<Record<string, string>>
): Promise<Record<string, string | null>> {
  const unknown = companies.filter((c) => !saved[c.isin] && ISIN_RE.test(c.isin));
  const [listings, heldMatches] = await Promise.all([
    unknown.length > 0 ? searchIsins(unknown.map((c) => c.isin)) : {},
    unknown.length > 0 ? lookUpCompanies(heldTickers) : {},
  ]);
  const held = new Map(
    heldTickers.map((ticker) => {
      const match = (heldMatches as Record<string, CompanyMatch>)[ticker];
      return [ticker, match?.status === "found" ? match.name : ""] as const;
    })
  );
  const found = listings as Record<string, Listing[]>;
  const doubtful = companies.filter((c) => !saved[c.isin] && !found[c.isin]?.length);
  const broker = await lookUpCompanies([...new Set(doubtful.flatMap((c) => c.brokerTickers))].filter((t) => TICKER_RE.test(t)));
  return Object.fromEntries(
    companies.map((c) => [c.isin, chooseTicker(c, { saved: saved[c.isin], listings: found[c.isin] ?? [], held, broker })])
  );
}
