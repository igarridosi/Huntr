"use client";

import { MessageSquareText } from "lucide-react";
import { AccountGate } from "@/components/auth/account-gate";
import { Button } from "@/components/ui/button";
import { MaterialPanel } from "@/components/ui/material-panel";
import { useTranscriptsStatus } from "@/hooks/use-transcripts";
import { MAX_COMPANIES } from "@/lib/transcripts/api";
import { TranscriptsReader } from "./transcripts-reader";

interface TranscriptsPanelProps {
  ticker: string;
  /** "2027Q2", or null before one is chosen. */
  quarter: string | null;
  onChange: (next: { ticker?: string; quarter?: string | null }) => void;
}

/** Transcripts, for whoever the server says may open them. */
export function TranscriptsPanel(props: TranscriptsPanelProps) {
  const status = useTranscriptsStatus();

  if (status.data?.access === "open") return <TranscriptsReader {...props} allowance={status.data.allowance} />;
  if (status.data?.access === "guest") {
    return (
      <AccountGate
        title="Create a free account to read earnings calls"
        text={`Transcripts and their summaries are only available to registered users. Sign up free to open ${MAX_COMPANIES} companies a day, with every quarter of each.`}
      />
    );
  }
  if (status.data?.access === "closed") return <NotHereYet />;
  if (status.isError) {
    return (
      <MaterialPanel className="flex flex-col items-center gap-3 px-6 py-14 text-center" role="alert">
        <p className="text-sm text-snow-peak">Transcripts could not be loaded</p>
        <Button variant="outline" size="sm" onClick={() => status.refetch()}>
          Try again
        </Button>
      </MaterialPanel>
    );
  }
  return <MaterialPanel className="h-64 animate-pulse motion-reduce:animate-none" aria-busy="true" aria-label="Loading transcripts" />;
}

/**
 * For readers they are not offered to yet: Transcripts keep their place in
 * Tracks, and say plainly why they are not here.
 */
function NotHereYet() {
  return (
    <MaterialPanel className="flex flex-col items-center gap-3 px-6 py-14 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-sunset-orange/25 bg-sunset-orange/10">
          <MessageSquareText className="h-6 w-6 text-sunset-orange" aria-hidden />
        </div>
        <h2 className="text-lg font-semibold tracking-[-0.015em] text-snow-peak">Earnings call transcripts are not here yet</h2>
        <p className="max-w-lg text-sm leading-relaxed text-mist">
          What management says belongs next to what it does. The free transcript sources do not yet reach the coverage and
          accuracy the rest of Huntr holds itself to, so this waits for an official provider rather than showing text we
          cannot stand behind.
        </p>
    </MaterialPanel>
  );
}
