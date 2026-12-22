import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { QUERY_KEYS } from "@/lib/constants";
import { fetchStockSnapshots, MarketDataUnavailableError, MAX_SNAPSHOT_TICKERS, withSnapshots } from "../stock-snapshots";

/** Answers like the route, but backwards: the order must come from the items. */
function serve(missing: string[] = []) {
  const fetchMock = vi.fn(async (url: string) => {
    const tickers = new URL(url, "http://localhost").searchParams.get("tickers")!.split(",").reverse();
    return Response.json(
      Object.fromEntries(
        tickers.map((ticker) => [
          ticker,
          missing.includes(ticker)
            ? { profile: null, quote: null }
            : { profile: { ticker, sector: `${ticker} sector` }, quote: { ticker, price: ticker.length } },
        ])
      )
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("withSnapshots", () => {
  it("one request keeps a watchlist's order, notes, tags and buy prices", async () => {
    const fetchMock = serve(["GONE"]);
    const items = [
      { ticker: "MSFT", added_at: "2026-01-02", notes: "wait for 380", tags: ["Growth"], target_price: 380 },
      { ticker: "GONE", added_at: "2026-01-03", notes: "delisted?", tags: [], target_price: null },
      { ticker: "AAPL", added_at: "2026-01-01", notes: "", tags: ["Value Play", "Blue Chip"], target_price: 150 },
    ];
    const entries = await withSnapshots(items, new QueryClient());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(entries).toMatchObject(items);
    expect(entries.map((e) => e.profile?.sector ?? null)).toEqual(["MSFT sector", null, "AAPL sector"]);
    expect(entries.map((e) => e.quote?.ticker ?? null)).toEqual(["MSFT", null, "AAPL"]);
  });

  it("one request keeps a portfolio's positions", async () => {
    const fetchMock = serve();
    const positions = [
      { ticker: "V", shares: 3, avg_cost: 210.5, added_at: "2026-02-01", notes: "core" },
      { ticker: "JPM", shares: 0.25, avg_cost: 140, added_at: "2026-02-02", notes: "" },
    ];
    const joined = await withSnapshots(positions, new QueryClient());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(joined).toEqual(
      positions.map((p) => ({
        ...p,
        profile: { ticker: p.ticker, sector: `${p.ticker} sector` },
        quote: { ticker: p.ticker, price: p.ticker.length },
      }))
    );
  });

  it("leaves what arrived in each company's own cache, but no nulls", async () => {
    serve(["GONE"]);
    const client = new QueryClient();
    await withSnapshots([{ ticker: "AAPL" }, { ticker: "GONE" }], client);
    expect(client.getQueryData(QUERY_KEYS.STOCK_PROFILE("AAPL"))).toMatchObject({ ticker: "AAPL" });
    expect(client.getQueryData(QUERY_KEYS.STOCK_QUOTE("AAPL"))).toMatchObject({ ticker: "AAPL" });
    expect(client.getQueryState(QUERY_KEYS.STOCK_PROFILE("GONE"))).toBeUndefined();
    expect(client.getQueryState(QUERY_KEYS.STOCK_QUOTE("GONE"))).toBeUndefined();
  });

  it("replaces an older quote and keeps a newer one", async () => {
    serve();
    const client = new QueryClient();
    const now = Date.now();
    client.setQueryData(QUERY_KEYS.STOCK_QUOTE("AAPL"), { price: 1 }, { updatedAt: now - 60_000 });
    client.setQueryData(QUERY_KEYS.STOCK_QUOTE("MSFT"), { price: 2 }, { updatedAt: now + 60_000 });
    await withSnapshots([{ ticker: "AAPL" }, { ticker: "MSFT" }], client);
    expect(client.getQueryData(QUERY_KEYS.STOCK_QUOTE("AAPL"))).toMatchObject({ ticker: "AAPL" });
    expect(client.getQueryData(QUERY_KEYS.STOCK_QUOTE("MSFT"))).toEqual({ price: 2 });
  });
});

describe("fetchStockSnapshots", () => {
  it("asks in blocks past the maximum and merges the answers", async () => {
    const fetchMock = serve();
    const tickers = Array.from({ length: MAX_SNAPSHOT_TICKERS + 5 }, (_, i) => `T${i}`);
    expect(Object.keys(await fetchStockSnapshots(tickers))).toHaveLength(tickers.length);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("asks for nothing when there is nothing to ask", async () => {
    const fetchMock = serve();
    expect(await fetchStockSnapshots([])).toEqual({});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws when the request fails, rather than reporting unknown companies", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Upstream failure" }, { status: 502 })));
    await expect(fetchStockSnapshots(["AAPL"])).rejects.toThrow("502");
  });

  it("tells an outage from a request it got wrong", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(fetchStockSnapshots(["AAPL"])).rejects.toBeInstanceOf(MarketDataUnavailableError);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Invalid tickers" }, { status: 400 })));
    await expect(fetchStockSnapshots(["A B"])).rejects.not.toBeInstanceOf(MarketDataUnavailableError);
  });
});
