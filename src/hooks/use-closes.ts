"use client";

import { useQuery } from "@tanstack/react-query";
import { STALE_TIMES } from "@/lib/constants";
import { fetchCloses, type PriceHistory } from "@/lib/portfolio/prices";

/** Daily closes since a date, by symbol. Nothing is asked for an empty list. */
export function useCloses(symbols: readonly string[], from: string) {
  const unique = [...new Set(symbols)].sort();
  return useQuery<PriceHistory>({
    queryKey: ["closes", from, unique.join(",")],
    queryFn: () => fetchCloses(unique, from),
    staleTime: STALE_TIMES.QUOTE,
    enabled: unique.length > 0,
  });
}
