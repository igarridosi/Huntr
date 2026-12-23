import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const lookupStockProfile = vi.fn();
const lookupStockQuote = vi.fn();
vi.mock("@/lib/api", () => ({
  lookupStockProfile: (t: string) => lookupStockProfile(t),
  lookupStockQuote: (t: string) => lookupStockQuote(t),
}));

import { GET } from "../route";
import { MAX_SNAPSHOT_TICKERS } from "@/lib/stock-snapshots";

const get = (query: string) => GET(new NextRequest(`http://localhost/api/market/snapshots${query}`));
const found = (data: unknown) => ({ status: "found", data });
const missing = { status: "missing", data: null };
const unavailable = { status: "unavailable", data: null };
const names = (n: number) => Array.from({ length: n }, (_, i) => `T${i}`);

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  lookupStockProfile.mockReset().mockImplementation(async (ticker: string) => found({ ticker, sector: "Technology" }));
  lookupStockQuote.mockReset().mockImplementation(async (ticker: string) => found({ ticker, price: 10 }));
});

describe("GET /api/market/snapshots", () => {
  it.each(["", "?tickers=", "?tickers=,,", "?tickers=AAPL,DROP%20TABLE", "?tickers=ABCDEFGHIJKLM"])(
    "refuses %j without reading anything",
    async (query) => {
      expect((await get(query)).status).toBe(400);
      expect(lookupStockProfile).not.toHaveBeenCalled();
      expect(lookupStockQuote).not.toHaveBeenCalled();
    }
  );

  it("takes the maximum and refuses one more", async () => {
    expect((await get(`?tickers=${names(MAX_SNAPSHOT_TICKERS + 1).join(",")}`)).status).toBe(400);
    expect(lookupStockProfile).not.toHaveBeenCalled();

    const res = await get(`?tickers=${names(MAX_SNAPSHOT_TICKERS).join(",")}`);
    expect(res.status).toBe(200);
    expect(Object.keys(await res.json())).toHaveLength(MAX_SNAPSHOT_TICKERS);
  });

  it("reads a repeated company once, whatever its case", async () => {
    const res = await get("?tickers=aapl,AAPL,%20msft");
    expect(Object.keys(await res.json()).sort()).toEqual(["AAPL", "MSFT"]);
    expect(lookupStockProfile).toHaveBeenCalledTimes(2);
    expect(lookupStockQuote).toHaveBeenCalledTimes(2);
  });

  it("returns the profile with its sector, and the quote", async () => {
    expect(await (await get("?tickers=AAPL")).json()).toEqual({
      AAPL: { profile: { ticker: "AAPL", sector: "Technology" }, quote: { ticker: "AAPL", price: 10 } },
    });
  });

  it("one company failing leaves the others whole", async () => {
    lookupStockProfile.mockImplementation(async (ticker: string) => {
      if (ticker === "BAD") throw new Error("upstream");
      return found({ ticker });
    });
    lookupStockQuote.mockImplementation(async (ticker: string) => {
      if (ticker === "BAD") throw new Error("upstream");
      return found({ ticker });
    });
    const res = await get("?tickers=AAPL,BAD,MSFT");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      AAPL: { profile: { ticker: "AAPL" }, quote: { ticker: "AAPL" } },
      BAD: { profile: null, quote: null, unavailable: true },
      MSFT: { profile: { ticker: "MSFT" }, quote: { ticker: "MSFT" } },
    });
  });

  it("says which companies could not be asked about, and which do not exist", async () => {
    const profiles: Record<string, unknown> = { NOPE: missing, DOWN: unavailable, HALF: missing, PRICED: found({}) };
    const quotes: Record<string, unknown> = { NOPE: missing, DOWN: unavailable, HALF: unavailable, PRICED: unavailable };
    lookupStockProfile.mockImplementation(async (ticker: string) => profiles[ticker]);
    lookupStockQuote.mockImplementation(async (ticker: string) => quotes[ticker]);
    expect(await (await get("?tickers=NOPE,DOWN,HALF,PRICED")).json()).toEqual({
      NOPE: { profile: null, quote: null },
      DOWN: { profile: null, quote: null, unavailable: true },
      HALF: { profile: null, quote: null, unavailable: true },
      PRICED: { profile: {}, quote: null },
    });
  });

  it("an unknown company is an answer; every read failing is an outage", async () => {
    lookupStockProfile.mockResolvedValue(missing);
    lookupStockQuote.mockResolvedValue(missing);
    expect((await get("?tickers=NOPE")).status).toBe(200);

    lookupStockProfile.mockResolvedValue(unavailable);
    lookupStockQuote.mockResolvedValue(unavailable);
    expect((await get("?tickers=AAPL,MSFT")).status).toBe(502);
  });

  it("reads at most 8 companies at a time", async () => {
    let running = 0;
    let peak = 0;
    lookupStockProfile.mockImplementation(async (ticker: string) => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      return found({ ticker });
    });
    await get(`?tickers=${names(30).join(",")}`);
    expect(peak).toBe(8);
  });
});
