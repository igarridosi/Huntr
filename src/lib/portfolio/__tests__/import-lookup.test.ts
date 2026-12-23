import { beforeEach, describe, expect, it, vi } from "vitest";
import { MarketDataUnavailableError } from "@/lib/stock-snapshots";
import { fetchRates, lookUpCompanies, rateTo } from "../import-lookup";
import { draftRows, previewRow } from "../import-preview";
import { parsePositions } from "../parse-positions";

const down = new Set<string>();
/** Symbols Yahoo answers with an empty record rather than "not found". */
const empty = new Set<string>();
const companies: Record<string, { name: string; currency?: string }> = {
  AAPL: { name: "Apple Inc.", currency: "USD" },
  MSFT: { name: "Microsoft", currency: "USD" },
  "BRK-B": { name: "Berkshire Hathaway", currency: "USD" },
  "VOD.L": { name: "Vodafone", currency: "GBp" },
  "ASML.AS": { name: "ASML", currency: "EUR" },
  ODD: { name: "No currency" },
};
const rates: Record<string, number> = { "EUR/USD": 1.2, "EUR/GBP": 0.8, "GBP/USD": 1.5 };

const fetchMock = vi.fn(async (raw: string) => {
  const url = new URL(raw, "http://localhost");
  if (url.pathname === "/api/market/fx") {
    const rate = rates[`${url.searchParams.get("from")}/${url.searchParams.get("to")}`];
    return rate ? Response.json({ rate }) : Response.json({}, { status: 502 });
  }
  const tickers = url.searchParams.get("tickers")!.split(",");
  if (down.has("*")) return Response.json({}, { status: 502 });
  return Response.json(
    Object.fromEntries(
      tickers.map((t) => {
        if (down.has(t)) return [t, { profile: null, quote: null, unavailable: true }];
        if (empty.has(t)) return [t, { profile: { name: t, exchange: "Unknown", currency: "USD" }, quote: null }];
        const c = companies[t];
        return [t, c ? { profile: { name: c.name, currency: "USD" }, quote: { price: 1, currency: c.currency } } : { profile: null, quote: null }];
      })
    )
  );
});
const asked = () => fetchMock.mock.calls.map(([url]) => decodeURIComponent(url).split("?")[1]);

beforeEach(() => {
  down.clear();
  empty.clear();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

/** What the preview shows for a pasted text. */
async function preview(text: string, currency = "USD", held: string[] = []) {
  const drafts = draftRows(parsePositions(text));
  const found = await lookUpCompanies(drafts.map((d) => d.ticker));
  const quoted = Object.values(found).flatMap((c) => (c.status === "found" && c.currency ? [c.currency] : []));
  const context = { currency, companies: found, rates: await fetchRates(currency, quoted), held: new Set(held) };
  return drafts.map((d) => previewRow(d, context));
}

describe("which company a symbol is", () => {
  it("tries the symbol as written first, and only then with a dash", async () => {
    expect((await lookUpCompanies(["AAPL", "BRK.B"]))["BRK.B"]).toMatchObject({ status: "found", ticker: "BRK-B" });
    expect(asked()).toEqual(["tickers=AAPL,BRK.B", "tickers=BRK-B"]);
  });

  it("is not fooled by the empty record Yahoo keeps for BRK.B", async () => {
    empty.add("BRK.B").add("MOG.A");
    const found = await lookUpCompanies(["BRK.B", "MOG.A"]);
    expect(found["BRK.B"]).toMatchObject({ status: "found", ticker: "BRK-B", name: "Berkshire Hathaway" });
    expect(found["MOG.A"]).toEqual({ status: "missing" });
  });

  it("keeps exchange suffixes, whether the company exists or not", async () => {
    const found = await lookUpCompanies(["VOD.L", "ASML.AS", "NOPE.L", "NOPE.DE", "NOPE.F"]);
    expect(found["VOD.L"]).toMatchObject({ ticker: "VOD.L" });
    expect(found["ASML.AS"]).toMatchObject({ ticker: "ASML.AS" });
    expect([found["NOPE.L"], found["NOPE.DE"], found["NOPE.F"]].map((c) => c.status)).toEqual(["missing", "missing", "missing"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not try the dash when the symbol could not be asked about", async () => {
    down.add("BRK.B");
    expect((await lookUpCompanies(["AAPL", "BRK.B"]))["BRK.B"]).toEqual({ status: "unavailable" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws when the service is down, rather than calling every company unknown", async () => {
    down.add("*");
    await expect(lookUpCompanies(["AAPL"])).rejects.toBeInstanceOf(MarketDataUnavailableError);
  });
});

describe("exchange rates", () => {
  it("asks once per pair, and not at all for the same currency", async () => {
    await fetchRates("EUR", ["USD", "USD", "GBp", "GBP", "EUR"]);
    expect(asked()).toEqual(["from=EUR&to=USD", "from=EUR&to=GBP"]);
  });

  it("tells pence from pounds", async () => {
    const got = await fetchRates("EUR", ["GBp"]);
    expect(rateTo("EUR", "GBp", got)).toBeCloseTo(80);
    expect(rateTo("EUR", "GBX", got)).toBeCloseTo(80);
    expect(rateTo("EUR", "GBP", got)).toBeCloseTo(0.8);
    expect(rateTo("GBP", "GBp", {})).toBe(100);
  });

  it("never supposes 1 when a rate is missing", async () => {
    const got = await fetchRates("CZK", ["USD"]);
    expect(rateTo("CZK", "USD", got)).toBeNull();
    expect(rateTo("CZK", "JPY", got)).toBeNull();
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    expect(rateTo("EUR", "USD", await fetchRates("EUR", ["USD"]))).toBeNull();
  });
});

describe("the preview", () => {
  it("converts to each company's currency and says what is new", async () => {
    const [apple, vodafone] = await preview("AAPL,2,100\nVOD.L,10,1", "EUR", ["AAPL"]);
    expect(apple).toMatchObject({ status: "updated", name: "Apple Inc.", position: { ticker: "AAPL", shares: 2, avg_cost: 120, original_cost: 100, original_currency: "EUR" } });
    expect(vodafone).toMatchObject({ status: "new", quoteCurrency: "GBp", position: { avg_cost: 80 } });
  });

  it("knows a held share class by the symbol it is saved under", async () => {
    expect((await preview("BRK.B,1,400", "USD", ["BRK-B"]))[0]).toMatchObject({ status: "updated", position: { ticker: "BRK-B" } });
  });

  it("holds back every row it cannot vouch for", async () => {
    down.add("MSFT");
    const rows = await preview("AAPL,1,100\nMSFT,1,100\nNOPE,1,100\nODD,1,100\nAAPL;1,234;5\n,1,2", "USD");
    expect(rows.map((r) => r.status)).toEqual(["new", "unavailable", "not-found", "unavailable", "error", "error"]);
    expect(rows.map((r) => !!r.position)).toEqual([true, false, false, false, false, false]);
  });

  it("holds back a row without an exchange rate", async () => {
    const [row] = await preview("AAPL,1,2000", "CZK");
    expect([row.status, row.position, row.converted]).toEqual(["unavailable", undefined, undefined]);
  });

  it("asks for a symbol just typed to be looked up", async () => {
    const [row] = await preview("AAPL,1,100");
    const typed = { ...row.draft, ticker: "msft" };
    expect(previewRow(typed, { currency: "USD", companies: {}, rates: {}, held: new Set() }).status).toBe("unchecked");
  });
});
