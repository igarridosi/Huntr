import { expect, it } from "vitest";
import type { EnrichedPosition } from "@/types/portfolio";
import { sectorGroups, sectorOf } from "../sectors";

const pos = (ticker: string, sector: string | null, market_value: number, cost_basis: number, day_gain_loss: number) =>
  ({
    ticker,
    profile: sector === null ? null : { sector },
    market_value,
    cost_basis,
    gain_loss: market_value - cost_basis,
    day_gain_loss,
    weight: market_value / 1000,
  }) as unknown as EnrichedPosition;

it("calls a fund a fund only when Yahoo does", () => {
  const profile = (sector: string, quote_type?: string, name = "Acme") => ({ sector, quote_type, name }) as EnrichedPosition["profile"];
  expect(sectorOf(profile("Unknown", "ETF"))).toBe("Funds");
  expect(sectorOf(profile("Unknown", "MUTUALFUND"))).toBe("Funds");
  expect(sectorOf(profile("Unknown", "EQUITY", "Acme Index Fund ETF"))).toBe("Unknown");
  expect(sectorOf(profile("Unknown", undefined, "Acme UCITS ETF"))).toBe("Unknown");
  expect(sectorOf(profile("Energy", "EQUITY"))).toBe("Energy");
  expect(sectorOf(null)).toBe("Unknown");
});

it("joins the names of one sector, and works out its weight and changes on the whole", () => {
  const groups = sectorGroups([
    pos("AMZN", "Consumer Cyclical", 100, 80, 0),
    pos("AAPL", "Technology", 300, 100, 30),
    pos("MSFT", "Information Technology", 200, 150, -5),
    pos("TSLA", "Consumer Discretionary", 150, 100, 10),
    pos("SPY", "Unknown", 200, 200, 0),
    pos("NEW", null, 50, 50, 0),
  ]);
  expect(groups.map((g) => [g.sector, g.positions.map((p) => p.ticker)])).toEqual([
    ["Information Technology", ["AAPL", "MSFT"]],
    ["Consumer Discretionary", ["AMZN", "TSLA"]],
    ["Unknown", ["SPY", "NEW"]],
  ]);
  expect(groups.reduce((sum, g) => sum + g.weight, 0)).toBeCloseTo(1, 12);
  expect(groups[0].weight).toBeCloseTo(0.5);
  // 25 made today on 475; 250 made in all on 250.
  expect(groups[0].todayPct).toBeCloseTo(25 / 475);
  expect(groups[0].allPct).toBeCloseTo(1);
});
