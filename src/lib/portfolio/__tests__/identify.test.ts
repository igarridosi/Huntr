import { afterEach, describe, expect, it, vi } from "vitest";
import { MarketDataUnavailableError } from "@/lib/stock-snapshots";
import type { BrokerTrade } from "../broker-history";
import { brokerCompanies, chooseTicker, identifyCompanies, isSameName } from "../identify";
import { smallTradeTickers } from "../small-trades";

const company = (name: string, ...brokerTickers: string[]) => ({ isin: "US0000000001", name, brokerTickers });
const found = (ticker: string, name: string) => ({ status: "found" as const, ticker, name, currency: "USD" });
const none = { listings: [], held: new Map<string, string>(), broker: {} };

it("joins the tickers a broker has used for one ISIN", () => {
  const trade = (isin: string, brokerTicker: string) => ({ isin, brokerTicker, name: "elf Beauty" }) as BrokerTrade;
  expect(brokerCompanies([trade("A", "0EF"), trade("A", "ELF"), trade("B", "X")])).toEqual([
    { isin: "A", name: "elf Beauty", brokerTickers: ["0EF", "ELF"] },
    { isin: "B", name: "elf Beauty", brokerTickers: ["X"] },
  ]);
});

it.each([
  ["elf Beauty", "e.l.f. Beauty, Inc.", true],
  ["Alphabet (Class A)", "Alphabet Inc.", true],
  ["Taiwan Semiconductor Manufacturing", "Taiwan Semiconductor Manufacturing Company Limited", true],
  ["Var Energi", "Vår Energi ASA", true],
  ["On", "ON Semiconductor Corporation", false],
  ["Berkshire Hathaway (Class B)", "Bryn Mawr Bank Corporation", false],
  ["", "Inc.", false],
])("%s and %s: %s", (a, b, same) => expect(isSameName(a, b)).toBe(same));

describe("choosing a ticker", () => {
  it("takes what the ISIN says over the broker's ticker", () => {
    const broker = { BRYN: found("BRYN", "Bryn Mawr Bank Corporation") };
    const listings = [{ symbol: "BRK-B", name: "Berkshire Hathaway Inc." }];
    expect(chooseTicker(company("Berkshire Hathaway (Class B)", "BRYN"), { ...none, listings, broker })).toBe("BRK-B");
    expect(chooseTicker(company("Berkshire Hathaway (Class B)", "BRYN"), { ...none, broker })).toBeNull();
  });
  it("prefers the listing already held", () => {
    const listings = [{ symbol: "ASML.AS", name: "ASML Holding N.V." }];
    expect(chooseTicker(company("ASML", "ASML"), { ...none, listings, held: new Map([["ASML", "ASML Holding N.V."]]) })).toBe("ASML");
  });
  it("does not take another share class for the one held", () => {
    const held = new Map([["GOOG", "Alphabet Inc."]]);
    expect(chooseTicker(company("Alphabet (Class A)", "GOOGL"), { ...none, held, broker: { GOOGL: found("GOOGL", "Alphabet Inc.") } })).toBe("GOOGL");
  });
  it("does not take a warrant for the shares held, though Yahoo names both the same", () => {
    const listings = [{ symbol: "ACMEW", name: "Acme Inc." }];
    const held = new Map([["ACME", "Acme Inc."]]);
    expect(chooseTicker(company("Acme - Series A Warrant (Expiring 20/11/26)", "ACMEW"), { ...none, listings, held })).toBe("ACMEW");
  });
  it("proposes the broker's ticker only when the name is the same", () => {
    expect(chooseTicker(company("Acme", "ACM"), { ...none, broker: { ACM: found("ACM", "Acme Corp") } })).toBe("ACM");
    expect(chooseTicker(company("Acme", "ACM"), { ...none, broker: { ACM: found("ACM", "Acacia Mining") } })).toBeNull();
  });
  it("remembers what the user chose", () => {
    expect(chooseTicker(company("Acme"), { ...none, saved: "ACME.L", listings: [{ symbol: "ACM", name: "Acme" }] })).toBe("ACME.L");
  });
});

describe("asking the market", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("does not mistake an outage for an unknown company", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 502 }));
    await expect(identifyCompanies([company("Acme", "ACM")], [], {})).rejects.toBeInstanceOf(MarketDataUnavailableError);
  });
  it("asks for nothing when every company was chosen before", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await identifyCompanies([company("Acme", "ACM")], ["KO"], { US0000000001: "ACME" })).toEqual({ US0000000001: "ACME" });
    expect(fetch).not.toHaveBeenCalled();
  });
});

it("hides only companies sold in full whose largest operation was under 50 €", () => {
  const tx = (ticker: string, total: number, total_currency = "EUR") => ({
    id: ticker + total, ticker, side: "buy" as const, shares: 1, price: total, executed_at: "2026-01-01", realized_gain_loss: 0, total, total_currency,
  });
  const small = smallTradeTickers(
    [tx("TINY", 10), tx("TINY", 49.99), tx("ONCE", 10), tx("ONCE", 50), tx("HELD", 5), tx("USD", 60, "USD"), tx("NORATE", 1, "XXX")],
    [{ ticker: "HELD" }],
    (amount, currency) => (currency === "EUR" ? amount : currency === "USD" ? amount * 0.8 : null)
  );
  expect([...small]).toEqual(["TINY", "USD"]);
});
