import { toGicsSector } from "@/lib/screener/sectors";
import type { EnrichedPosition } from "@/types/portfolio";

export interface SectorGroup {
  /** A GICS name, "Funds", or "Unknown" for a company without one. */
  sector: string;
  positions: EnrichedPosition[];
  market_value: number;
  /** Share of the portfolio, from 0 to 1. */
  weight: number;
  /** Changes of the group as a whole, as fractions. */
  todayPct: number;
  allPct: number;
}

const FUND_TYPES = new Set(["ETF", "MUTUALFUND"]);

/** Whether it is a fund is for Yahoo to say: a name with "Fund" in it proves nothing. */
export function isFund(profile: EnrichedPosition["profile"]): boolean {
  return FUND_TYPES.has(profile?.quote_type ?? "");
}

export function sectorOf(profile: EnrichedPosition["profile"]): string {
  return toGicsSector(profile?.sector) ?? (isFund(profile) ? "Funds" : "Unknown");
}

/**
 * The positions by sector, largest first. Profiles name one sector in more
 * than one way ("Technology", "Information Technology"), so the names are
 * unified before anything is added up.
 */
export function sectorGroups(positions: readonly EnrichedPosition[]): SectorGroup[] {
  const groups = new Map<string, EnrichedPosition[]>();
  for (const pos of positions) {
    const sector = sectorOf(pos.profile);
    const group = groups.get(sector);
    if (group) group.push(pos);
    else groups.set(sector, [pos]);
  }
  return [...groups]
    .map(([sector, group]) => {
      const sum = (read: (p: EnrichedPosition) => number) => group.reduce((total, p) => total + read(p), 0);
      const market_value = sum((p) => p.market_value);
      const cost = sum((p) => p.cost_basis);
      const today = sum((p) => p.day_gain_loss);
      return {
        sector,
        positions: group,
        market_value,
        weight: sum((p) => p.weight),
        todayPct: market_value - today > 0 ? today / (market_value - today) : 0,
        allPct: cost > 0 ? sum((p) => p.gain_loss) / cost : 0,
      };
    })
    .sort((a, b) => b.market_value - a.market_value);
}
