import { isFund } from "@/lib/portfolio/sectors";
import type { EnrichedPosition } from "@/types/portfolio";

/** A figure for the portfolio, and the share of its money the figure speaks for (0-1). */
export interface WeightedMetric {
  value: number | null;
  coverage: number;
}

type Weighed = Pick<EnrichedPosition, "weight" | "quote" | "profile">;

/**
 * What the portfolio pays for a dollar of earnings: the harmonic mean, which
 * is total price over total earnings. Averaging the P/Es themselves lets one
 * company with next to no earnings set the figure for everyone.
 *
 * Only companies that earn something: a loss has no P/E, and a fund's is an
 * average of its own that says nothing of the companies picked here.
 */
export function weightedPe(positions: readonly Weighed[]): WeightedMetric {
  let coverage = 0;
  let earnings = 0;
  for (const { weight, quote, profile } of positions) {
    const pe = quote?.pe_ratio ?? 0;
    if (!(pe > 0) || !Number.isFinite(pe) || !(weight > 0) || isFund(profile)) continue;
    coverage += weight;
    earnings += weight / pe;
  }
  return { value: earnings > 0 ? coverage / earnings : null, coverage };
}
