import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PortfolioPosition, PortfolioStore } from "@/types/portfolio";

vi.mock("@/providers/supabase-provider", () => ({
  useSupabase: () => ({
    supabase: { from: () => ({ upsert: async () => ({ error: null }) }) },
    user: { id: "u1" },
    isLoading: false,
  }),
}));
vi.mock("@/providers/auth-gate-provider", () => ({ useAuthGate: () => ({ openGate: vi.fn() }) }));

import { usePortfolio } from "@/hooks/use-portfolio";

const KEY = ["portfolio", "v1", "u1"];
/** 100 € a share, pasted with the euro at 1.07 dollars. */
const pasted: PortfolioPosition = {
  ticker: "ACME", shares: 10, avg_cost: 107, original_cost: 100, original_currency: "EUR", added_at: "2025-01-01T00:00:00.000Z", notes: "",
};
const withoutPaid: PortfolioPosition = { ticker: "ACME", shares: 10, avg_cost: 107, added_at: "2025-01-01T00:00:00.000Z", notes: "" };

function page(position: PortfolioPosition, { currency = "EUR", quoted = "USD", rate = 1.2 as number | null } = {}) {
  const client = new QueryClient();
  client.setQueryData(KEY, {
    activePortfolioId: "a",
    portfolios: [{ id: "a", name: "a", positions: [position], transaction_history: [], created_at: "2025-01-01", realized_gain_loss: 0, currency }],
  });
  const quote = { price: 132, currency: quoted, day_change_percent: 0 };
  client.setQueryData(["portfolio", "enriched", "a", "ACME"], [{ ...position, profile: null, quote }]);
  const from = new Date(Date.parse(new Date().toISOString().slice(0, 10)) - 14 * 86_400_000).toISOString().slice(0, 10);
  client.setQueryData(["closes", from, "EURUSD=X"], rate ? { "EURUSD=X": { currency: "USD", closes: [{ date: from, close: rate }] } } : {});
  const read = () => {
    let value!: ReturnType<typeof usePortfolio>;
    const Probe = ({ report }: { report: (v: ReturnType<typeof usePortfolio>) => void }) => {
      report(usePortfolio());
      return null;
    };
    renderToString(createElement(QueryClientProvider, { client }, createElement(Probe, { report: (v) => (value = v) })));
    return value;
  };
  return { read, saved: () => client.getQueryData<PortfolioStore>(KEY)!.portfolios[0].positions[0] };
}

describe("a cost of 100 €, with the euro going from 1.07 to 1.20 dollars", () => {
  it("is still 100 € in euros, and so are the gain and the totals", () => {
    const { positions, summary } = page(pasted).read();
    // Worth 132 / 1.20 = 110 €.
    expect(positions[0].cost_basis).toBe(1000);
    expect(positions[0].gain_loss).toBeCloseTo(100);
    expect(positions[0].gain_loss_percent).toBeCloseTo(0.1);
    expect(summary).toMatchObject({ total_cost_basis: 1000 });
    expect(summary.unrealized_gain_loss_percent).toBeCloseTo(0.1);
  });
  it("is what it was in another currency, and in positions without it", () => {
    expect(page(pasted, { currency: "USD" }).read().positions[0].cost_basis).toBe(1070);
    expect(page(withoutPaid).read().positions[0].cost_basis).toBeCloseTo(1070 / 1.2);
  });
  it("is not taken for a loss when there is no rate for the price", () => {
    const { positions, noRate } = page(pasted, { rate: null }).read();
    expect(positions[0]).toMatchObject({ cost_basis: 0, gain_loss: 0 });
    expect(noRate).toEqual(["ACME"]);
  });
});

describe("the original cost afterwards", () => {
  const paid = { original_cost: 100, original_currency: "EUR" };

  it("stays when shares are sold", () => {
    const { read, saved } = page(pasted);
    read().applyTransaction("ACME", "sell", 4, 130);
    expect(saved()).toMatchObject({ shares: 6, avg_cost: 107, ...paid });
  });
  it.each(["applyTransaction", "addPosition"] as const)("averages with a purchase in the same currency, not in another (%s)", (how) => {
    const buy = (quoted: string) => {
      const { read, saved } = page(pasted, { quoted });
      if (how === "addPosition") read().addPosition("ACME", 10, 120);
      else read().applyTransaction("ACME", "buy", 10, 120);
      return saved();
    };
    expect(buy("EUR")).toMatchObject({ shares: 20, avg_cost: 113.5, original_cost: 110, original_currency: "EUR" });
    expect(buy("USD")).toMatchObject({ shares: 20, avg_cost: 113.5 });
    expect(buy("USD")).not.toHaveProperty("original_cost");
  });
  it("goes when the average is edited, not when anything else is", () => {
    const { read, saved } = page(pasted);
    read().updatePosition("ACME", { shares: 12, avg_cost: 107, notes: "hi" });
    expect(saved()).toMatchObject({ shares: 12, notes: "hi", ...paid });
    read().updatePosition("ACME", { avg_cost: 90 });
    expect(saved()).toMatchObject({ avg_cost: 90 });
    expect(saved()).not.toHaveProperty("original_cost");
    expect(saved()).not.toHaveProperty("original_currency");
  });
});
