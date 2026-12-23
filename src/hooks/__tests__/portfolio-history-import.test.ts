import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PortfolioStore } from "@/types/portfolio";

const { upsert } = vi.hoisted(() => ({ upsert: vi.fn() }));
vi.mock("@/providers/supabase-provider", () => ({
  useSupabase: () => ({ supabase: { from: () => ({ upsert }) }, user: { id: "u1" }, isLoading: false }),
}));
vi.mock("@/providers/auth-gate-provider", () => ({ useAuthGate: () => ({ openGate: vi.fn() }) }));

import { usePortfolio } from "@/hooks/use-portfolio";
import { readBrokerHistory } from "@/lib/portfolio/broker-history";

const key = ["portfolio", "v1", "u1"];
const held = { ticker: "ACME", shares: 4, avg_cost: 100, added_at: "2024-01-01T00:00:00.000Z", notes: "mine" };
/** As saved before any of the new fields existed. */
const old = { id: "a", name: "a", positions: [held], transaction_history: [], created_at: "2024-01-01", realized_gain_loss: 50 };

function render(client: QueryClient) {
  let value!: ReturnType<typeof usePortfolio>;
  const Probe = ({ report }: { report: (v: ReturnType<typeof usePortfolio>) => void }) => {
    report(usePortfolio());
    return null;
  };
  renderToString(createElement(QueryClientProvider, { client }, createElement(Probe, { report: (v) => (value = v) })));
  return value;
}

function store(portfolio: object) {
  const client = new QueryClient();
  client.setQueryData(key, { activePortfolioId: "a", portfolios: [portfolio] });
  client.setQueryData(["portfolio", "enriched", "a", "ACME"], [{ ...held, profile: null, quote: { price: 200, currency: "USD", day_change_percent: 0 } }]);
  return client;
}

it("reads a portfolio saved before histories existed as it always did", () => {
  expect(render(store(old))).toMatchObject({
    currency: "USD",
    opening: [],
    noRate: [],
    // The 100% is of the 400 still on paper; the 50 realised stay apart.
    summary: { total_market_value: 800, total_cost_basis: 400, unrealized_gain_loss: 400, unrealized_gain_loss_percent: 1, realized_gain_loss: 50 },
  });
});

it("saves a history in one write, twice the same, and touches no position", () => {
  upsert.mockResolvedValue({ error: null });
  const client = store(old);
  const history = readBrokerHistory([
    `Action,Time,ISIN,Ticker,ID,No. of shares,Price / share,Currency (Price / share),Total,Currency (Total)
Market buy,2025-01-02 10:00:00,US0000000001,ACM,1,1,100,USD,100,USD`,
  ])!;
  render(client).importHistory(history, { US0000000001: "ACME" });
  expect(upsert).toHaveBeenCalledTimes(1);
  const [saved] = client.getQueryData<PortfolioStore>(key)!.portfolios;
  expect(saved).toMatchObject({ positions: [held], realized_gain_loss: 50, opening_positions: [{ ticker: "ACME", shares: 3, date: "2025-01-02" }] });
  expect(saved.transaction_history).toHaveLength(1);
  render(client).importHistory(history, { US0000000001: "ACME" });
  expect(client.getQueryData<PortfolioStore>(key)!.portfolios[0]).toEqual(saved);
});

it("shows totals in euros, and leaves out what it has no rate for", () => {
  const client = store({ ...old, currency: "EUR", cash: 100 });
  expect(render(client).noRate).toEqual([]); // still loading
  const from = new Date(Date.parse(new Date().toISOString().slice(0, 10)) - 14 * 86_400_000).toISOString().slice(0, 10);
  client.setQueryData(["closes", from, "EURUSD=X"], { "EURUSD=X": { currency: "USD", closes: [{ date: from, close: 1.25 }] } });
  expect(render(client)).toMatchObject({ cash: 80, summary: { total_market_value: 640, total_cost_basis: 320, realized_gain_loss: 40 } });
  client.setQueryData(["closes", from, "EURUSD=X"], {});
  expect(render(client).noRate).toEqual(["ACME"]);
});
