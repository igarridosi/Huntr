import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const getStockProfile = vi.fn();
const getStockQuote = vi.fn();
vi.mock("@/lib/api", () => ({
  getStockProfile: (t: string) => getStockProfile(t),
  getStockQuote: (t: string) => getStockQuote(t),
}));

import { GET } from "../route";
import { MAX_SNAPSHOT_TICKERS } from "@/lib/stock-snapshots";

const get = (query: string) => GET(new NextRequest(`http://localhost/api/market/snapshots${query}`));
const names = (n: number) => Array.from({ length: n }, (_, i) => `T${i}`);

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  getStockProfile.mockReset().mockImplementation(async (ticker: string) => ({ ticker, sector: "Technology" }));
  getStockQuote.mockReset().mockImplementation(async (ticker: string) => ({ ticker, price: 10 }));
});

describe("GET /api/market/snapshots", () => {
  it.each(["", "?tickers=", "?tickers=,,", "?tickers=AAPL,DROP%20TABLE", "?tickers=ABCDEFGHIJKLM"])(
    "refuses %j without reading anything",
    async (query) => {
      expect((await get(query)).status).toBe(400);
      expect(getStockProfile).not.toHaveBeenCalled();
      expect(getStockQuote).not.toHaveBeenCalled();
    }
  );

  it("takes the maximum and refuses one more", async () => {
    expect((await get(`?tickers=${names(MAX_SNAPSHOT_TICKERS + 1).join(",")}`)).status).toBe(400);
    expect(getStockProfile).not.toHaveBeenCalled();

    const res = await get(`?tickers=${names(MAX_SNAPSHOT_TICKERS).join(",")}`);
    expect(res.status).toBe(200);
    expect(Object.keys(await res.json())).toHaveLength(MAX_SNAPSHOT_TICKERS);
  });

  it("reads a repeated company once, whatever its case", async () => {
    const res = await get("?tickers=aapl,AAPL,%20msft");
    expect(Object.keys(await res.json()).sort()).toEqual(["AAPL", "MSFT"]);
    expect(getStockProfile).toHaveBeenCalledTimes(2);
    expect(getStockQuote).toHaveBeenCalledTimes(2);
  });

  it("returns the profile with its sector, and the quote", async () => {
    expect(await (await get("?tickers=AAPL")).json()).toEqual({
      AAPL: { profile: { ticker: "AAPL", sector: "Technology" }, quote: { ticker: "AAPL", price: 10 } },
    });
  });

  it("one company failing leaves the others whole", async () => {
    getStockProfile.mockImplementation(async (ticker: string) => {
      if (ticker === "BAD") throw new Error("upstream");
      return { ticker };
    });
    getStockQuote.mockImplementation(async (ticker: string) => {
      if (ticker === "BAD") throw new Error("upstream");
      return { ticker };
    });
    const res = await get("?tickers=AAPL,BAD,MSFT");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      AAPL: { profile: { ticker: "AAPL" }, quote: { ticker: "AAPL" } },
      BAD: { profile: null, quote: null },
      MSFT: { profile: { ticker: "MSFT" }, quote: { ticker: "MSFT" } },
    });
  });

  it("an unknown company is an answer; every read failing is an outage", async () => {
    getStockProfile.mockResolvedValue(null);
    getStockQuote.mockResolvedValue(null);
    expect((await get("?tickers=NOPE")).status).toBe(200);

    getStockProfile.mockRejectedValue(new Error("down"));
    getStockQuote.mockRejectedValue(new Error("down"));
    expect((await get("?tickers=AAPL,MSFT")).status).toBe(502);
  });

  it("reads at most 8 companies at a time", async () => {
    let running = 0;
    let peak = 0;
    getStockProfile.mockImplementation(async (ticker: string) => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      return { ticker };
    });
    await get(`?tickers=${names(30).join(",")}`);
    expect(peak).toBe(8);
  });
});
