import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextRequest } from "next/server";
import type { Portfolio, PortfolioImportResult, PortfolioStore } from "@/types/portfolio";

/**
 * A CSV import end to end: the real hook, the real route and the real Yahoo
 * layer. Only `quoteSummary` itself and Supabase are stand-ins, since the
 * fault these tests are about was an error swallowed in between.
 */
const { quoteSummary, upsert } = vi.hoisted(() => ({ quoteSummary: vi.fn(), upsert: vi.fn() }));
vi.mock("yahoo-finance2", () => ({
  default: class {
    quoteSummary = quoteSummary;
  },
}));
const noDatabase = () => {
  throw new Error("no database in tests");
};
vi.mock("@/lib/supabase/server", () => ({ createClient: noDatabase }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: noDatabase }));
vi.mock("@/providers/supabase-provider", () => ({
  useSupabase: () => ({ supabase: { from: () => ({ upsert }) }, user: { id: "u1" }, isLoading: false }),
}));
vi.mock("@/providers/auth-gate-provider", () => ({ useAuthGate: () => ({ openGate: vi.fn() }) }));

const position = (ticker: string, shares: number, avg_cost = 100) => ({
  ticker,
  shares,
  avg_cost,
  added_at: "2026-01-01T00:00:00.000Z",
  notes: "",
});

const company = (ticker: string) => ({ price: { longName: ticker, regularMarketPrice: 10 }, summaryProfile: {} });
/** Yahoo's answer, word for word, for a symbol it does not know. */
const notFound = (ticker: string) => new Error(`Quote not found for symbol: ${ticker}`);

/** Everything exists, but for the tickers given their own error. */
function yahoo(errors: Record<string, (ticker: string) => unknown> = {}) {
  quoteSummary.mockImplementation(async (ticker: string) => {
    if (errors[ticker]) throw errors[ticker](ticker);
    return company(ticker);
  });
}

async function importCsv(csv: string, positions: Portfolio["positions"]) {
  // Fresh modules: the server keeps what it has read in memory.
  vi.resetModules();
  const { GET } = await import("@/app/api/market/snapshots/route");
  const { MarketDataUnavailableError } = await import("@/lib/stock-snapshots");
  const { usePortfolio } = await import("@/hooks/use-portfolio");
  vi.stubGlobal("fetch", (url: string) => GET(new NextRequest(new URL(url, "http://localhost"))));

  const key = ["portfolio", "v1", "u1"];
  const before: PortfolioStore = {
    activePortfolioId: "default",
    portfolios: [
      { id: "default", name: "Mine", positions, transaction_history: [], created_at: "2026-01-01", realized_gain_loss: 0 },
    ],
  };
  const client = new QueryClient();
  client.setQueryData(key, before);

  const onRender = vi.fn<(run: (csv: string) => Promise<PortfolioImportResult>) => void>();
  function Probe({ report }: { report: typeof onRender }) {
    report(usePortfolio().importFromCSV);
    return null;
  }
  renderToString(createElement(QueryClientProvider, { client }, createElement(Probe, { report: onRender })));
  const run = onRender.mock.calls[0][0];

  let result: PortfolioImportResult | null = null;
  let error: unknown = null;
  try {
    result = await run(csv);
  } catch (e) {
    error = e;
  }
  const after = client.getQueryData<PortfolioStore>(key)!;
  return {
    result,
    noMarketData: error instanceof MarketDataUnavailableError,
    unchanged: after === before && upsert.mock.calls.length === 0,
    positions: after.portfolios[0].positions,
    shares: Object.fromEntries(after.portfolios[0].positions.map((p) => [p.ticker, p.shares])),
  };
}

const formats = {
  huntr: (rows: Array<[string, number]>) =>
    ["Ticker,Shares,Avg Cost,Added At,Notes", ...rows.map(([t, n]) => `${t},${n},50,2026-01-01,`)].join("\n"),
};

// Each import loads the server modules afresh, which a busy machine does slowly.
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  quoteSummary.mockReset();
  upsert.mockReset().mockResolvedValue({ error: null });
});

describe.each(Object.entries(formats))("importing a %s CSV", (_format, csv) => {
  it("adds what the file brings when Yahoo answers", async () => {
    yahoo();
    const out = await importCsv(csv([["AAPL", 2], ["MSFT", 3]]), [position("KO", 5), position("AAPL", 1)]);
    expect(out.shares).toEqual({ KO: 5, AAPL: 3, MSFT: 3 });
    expect(out.result).toMatchObject({ success: true, skippedUnknownTickers: [] });
  });

  it("keeps what was paid for the positions it does not touch, and only for those", async () => {
    yahoo();
    const paid = { original_cost: 90, original_currency: "EUR" };
    const { positions } = await importCsv("Ticker,Shares,Avg Cost\nKO,5,100", [
      { ...position("AAPL", 5), ...paid },
      { ...position("KO", 5), ...paid },
    ]);
    expect(positions.find((p) => p.ticker === "AAPL")).toMatchObject(paid);
    expect(positions.find((p) => p.ticker === "KO")).toMatchObject({ shares: 10 });
    expect(positions.find((p) => p.ticker === "KO")).not.toHaveProperty("original_cost");
  });

  it("changes nothing when Yahoo is down", async () => {
    quoteSummary.mockRejectedValue(new TypeError("fetch failed"));
    const out = await importCsv(csv([["AAPL", 2], ["MSFT", 3]]), [position("KO", 5)]);
    expect(out).toMatchObject({ noMarketData: true, unchanged: true, shares: { KO: 5 } });
  });

  it.each([
    ["a throttle", () => Object.assign(new Error("Too Many Requests"), { name: "HTTPError", code: 429 })],
    ["a 404 page", () => Object.assign(new Error("Not Found"), { name: "HTTPError", code: 404 })],
    ["a payload that fails validation", () => Object.assign(new Error("Failed Yahoo Schema validation"), { name: "FailedYahooValidationError" })],
  ])("changes nothing when one company fails: %s", async (_what, error) => {
    yahoo({ MSFT: error });
    const out = await importCsv(csv([["AAPL", 2], ["MSFT", 3]]), [position("KO", 5)]);
    expect(out).toMatchObject({ noMarketData: true, unchanged: true, shares: { KO: 5 } });
  });

  it("changes nothing when a company comes back empty", async () => {
    quoteSummary.mockImplementation(async (ticker: string) => (ticker === "MSFT" ? {} : company(ticker)));
    const out = await importCsv(csv([["AAPL", 2], ["MSFT", 3]]), [position("KO", 5)]);
    expect(out).toMatchObject({ noMarketData: true, unchanged: true });
  });

  it("skips and reports a company that does not exist", async () => {
    yahoo({ ZZZZQQ: notFound });
    const out = await importCsv(csv([["AAPL", 2], ["ZZZZQQ", 3]]), [position("KO", 5)]);
    expect(out.shares).toEqual({ KO: 5, AAPL: 2 });
    expect(out.result).toMatchObject({ importedCount: expect.any(Number), skippedUnknownTickers: ["ZZZZQQ"] });
  });

  it("keeps a position already held that Yahoo no longer knows", async () => {
    yahoo({ TWTR: notFound, ATVI: notFound });
    const out = await importCsv(csv([["AAPL", 2], ["TWTR", 1]]), [position("TWTR", 4), position("ATVI", 7, 0)]);
    expect(out.shares).toEqual({ TWTR: 5, ATVI: 7, AAPL: 2 });
    expect(out.result?.skippedUnknownTickers).toEqual([]);
  });
});

it("leaves a broker's history to its own preview", async () => {
  yahoo();
  const out = await importCsv("Action,Time,ISIN,Ticker,Name,ID,No. of shares,Price / share\nMarket buy,2026-02-01,X,AAPL,N,1,2,50", [position("KO", 5)]);
  expect(out).toMatchObject({ unchanged: true, result: { mode: "unknown-format" } });
});

it("other callers of the profile and the quote still get null either way", async () => {
  vi.resetModules();
  const { getProfile, getPrice } = await import("@/lib/api/yahoo");
  yahoo({ NOPE: notFound, DOWN: () => new TypeError("fetch failed") });
  expect(await Promise.all([getProfile("NOPE"), getPrice("NOPE"), getProfile("DOWN"), getPrice("DOWN")])).toEqual([null, null, null, null]);
  expect(await getProfile("AAPL")).toMatchObject({ ticker: "AAPL" });
  expect(await getPrice("AAPL")).toMatchObject({ ticker: "AAPL" });
});
