"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSupabase } from "@/providers/supabase-provider";
import { STALE_TIMES } from "@/lib/constants";
import type { ListedPeriod, OpenAnswer, StatusAnswer } from "@/lib/transcripts/api";
import { quarterKey } from "@/lib/transcripts/periods";

// The account is part of every key: what one reader opened is never shown to
// the next one in the same tab.
const statusKey = (userId: string | null) => ["transcripts", "status", userId] as const;
const periodsKey = (userId: string | null, ticker: string) => ["transcripts", "periods", userId, ticker] as const;

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`Transcripts: ${response.status}`);
  return (await response.json()) as T;
}

export function useTranscriptsStatus() {
  const { user, isLoading } = useSupabase();
  return useQuery({
    queryKey: statusKey(user?.id ?? null),
    queryFn: async () => readJson<StatusAnswer>(await fetch("/api/transcripts/status")),
    enabled: !isLoading,
    staleTime: STALE_TIMES.WATCHLIST,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

/** Listing the quarters spends nothing. */
export function useTranscriptPeriods(ticker: string) {
  const { user } = useSupabase();
  return useQuery({
    queryKey: periodsKey(user?.id ?? null, ticker),
    queryFn: async () =>
      (await readJson<{ periods: ListedPeriod[] }>(await fetch(`/api/transcripts/periods?ticker=${encodeURIComponent(ticker)}`))).periods,
    enabled: ticker.length > 0,
    staleTime: STALE_TIMES.FINANCIALS,
    retry: 1,
  });
}

/**
 * Opens a transcript once `enabled`: it may spend a credit, so whoever calls
 * decides when. One that is open is not asked for again; a refusal is, the
 * next time it is chosen.
 */
export function useTranscript(ticker: string, quarter: string | null, enabled: boolean) {
  const { user } = useSupabase();
  const userId = user?.id ?? null;
  const client = useQueryClient();
  return useQuery({
    queryKey: ["transcripts", "open", userId, ticker, quarter],
    queryFn: async (): Promise<OpenAnswer> => {
      const response = await fetch("/api/transcripts/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticker, quarter }),
      });
      // A refusal has its own status and still says why.
      const answer = (await response.json()) as Partial<OpenAnswer>;
      if (!answer.outcome) throw new Error(`Transcripts: ${response.status}`);
      if (answer.allowance) client.setQueryData<StatusAnswer>(statusKey(userId), { access: "open", allowance: answer.allowance });
      if (answer.outcome === "ready") {
        client.setQueryData<ListedPeriod[]>(periodsKey(userId, ticker), (old) => old?.map((p) => (quarterKey(p) === quarter ? { ...p, saved: true } : p)));
      }
      return answer as OpenAnswer;
    },
    enabled: enabled && ticker.length > 0 && quarter !== null,
    staleTime: (query) => (query.state.data?.outcome === "ready" ? Infinity : 0),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}
