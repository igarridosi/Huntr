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

const held = { ticker: "AAPL", shares: 1, avg_cost: 100, added_at: "2024-01-01T00:00:00.000Z", notes: "mine" };
const portfolio = (id: string) => ({
  id,
  name: id,
  positions: [held],
  transaction_history: [
    { id: "t", ticker: "AAPL", side: "buy" as const, shares: 1, price: 100, executed_at: held.added_at, realized_gain_loss: 0 },
  ],
  created_at: "2024-01-01",
  realized_gain_loss: 42,
  cash: 7,
  show_cash: true,
});

it("saves a whole paste in one write, in the active portfolio only", () => {
  upsert.mockResolvedValue({ error: null });
  const key = ["portfolio", "v1", "u1"];
  const client = new QueryClient();
  client.setQueryData<PortfolioStore>(key, { activePortfolioId: "b", portfolios: [portfolio("a"), portfolio("b")] });

  const onRender = vi.fn<(run: ReturnType<typeof usePortfolio>["importPositions"]) => void>();
  function Probe({ report }: { report: typeof onRender }) {
    report(usePortfolio().importPositions);
    return null;
  }
  renderToString(createElement(QueryClientProvider, { client }, createElement(Probe, { report: onRender })));
  onRender.mock.calls[0][0](
    [
      { ticker: "AAPL", shares: 1, avg_cost: 200 },
      { ticker: "MSFT", shares: 2, avg_cost: 400 },
    ],
    "add"
  );

  const [a, b] = client.getQueryData<PortfolioStore>(key)!.portfolios;
  expect(a).toEqual(portfolio("a"));
  expect(b).toEqual({
    ...portfolio("b"),
    positions: [
      { ...held, shares: 2, avg_cost: 150 },
      { ticker: "MSFT", shares: 2, avg_cost: 400, added_at: expect.any(String), notes: "" },
    ],
  });
  expect(upsert).toHaveBeenCalledTimes(1);
});

it("values a position again when its shares change, without fetching prices", () => {
  upsert.mockResolvedValue({ error: null });
  const client = new QueryClient();
  client.setQueryData<PortfolioStore>(["portfolio", "v1", "u1"], { activePortfolioId: "b", portfolios: [portfolio("b")] });
  client.setQueryData(["portfolio", "enriched", "b", "AAPL"], [{ ...held, profile: null, quote: { price: 300 }, market_value: 300 }]);

  const seen: Array<ReturnType<typeof usePortfolio>> = [];
  function Probe({ report }: { report: (value: ReturnType<typeof usePortfolio>) => void }) {
    report(usePortfolio());
    return null;
  }
  const render = () => {
    renderToString(createElement(QueryClientProvider, { client }, createElement(Probe, { report: (v) => seen.push(v) })));
    return seen[seen.length - 1];
  };

  render().importPositions([{ ticker: "AAPL", shares: 3, avg_cost: 100 }], "add");
  const after = render();
  expect(after.positions[0]).toMatchObject({ shares: 4, market_value: 1200, cost_basis: 400, weight: 1 });
  expect(after.summary.total_market_value).toBe(1200);
});
