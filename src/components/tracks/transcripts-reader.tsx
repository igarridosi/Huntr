"use client";

import { useState, type ReactNode } from "react";
import { AlertTriangle, CalendarX2, Clock3, FileText, Hourglass, MessageSquareText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MaterialPanel } from "@/components/ui/material-panel";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { TickerLogo } from "@/components/ui/ticker-logo";
import { useStockProfile } from "@/hooks/use-stock-data";
import { useTranscript, useTranscriptPeriods } from "@/hooks/use-transcripts";
import { MAX_COMPANIES, MAX_DOWNLOADS, type Allowance, type ListedPeriod, type OpenedTranscript, type OpenFailure } from "@/lib/transcripts/api";
import { parseQuarterKey, quarterKey, quarterLabel } from "@/lib/transcripts/periods";
import type { Cite } from "@/lib/transcripts/summary";
import { cn } from "@/lib/utils";
import { TickerPicker } from "./ticker-picker";
import { SummaryView } from "./transcript-summary";
import { TranscriptText, type TurnFocus } from "./transcript-text";
import { useRecentTracks } from "./use-recent-tracks";

type View = "summary" | "text";

const VIEWS = [
  { key: "summary" as const, label: "Summary" },
  { key: "text" as const, label: "Full transcript" },
];

const monthOf = (yearMonth: string) =>
  new Date(`${yearMonth}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const dayOf = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
/** The reader's own clock: a UTC hour means little to most. */
const renewal = ({ renewsAt }: Allowance) => new Date(renewsAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

interface TranscriptsReaderProps {
  ticker: string;
  quarter: string | null;
  onChange: (next: { ticker?: string; quarter?: string | null }) => void;
  allowance: Allowance;
}

/**
 * The company and its quarters on the left, the call on the right. Looking
 * spends nothing: only opening a company's first transcript of the day does,
 * and it says so before.
 */
export function TranscriptsReader({ ticker, quarter: chosen, onChange, allowance }: TranscriptsReaderProps) {
  const periods = useTranscriptPeriods(ticker);
  const profile = useStockProfile(ticker);
  const [recent, remember] = useRecentTracks();
  const [view, setView] = useState<View>("summary");
  const [focus, setFocus] = useState<TurnFocus | null>(null);
  /** Kept from one quarter to the next, to follow a word across them. */
  const [query, setQuery] = useState("");
  /** The quarter the reader agreed to spend a credit on. */
  const [agreed, setAgreed] = useState<string | null>(null);

  const quarter = ticker && chosen && parseQuarterKey(chosen) ? chosen : null;
  const isOpenToday = allowance.companies.includes(ticker);
  const transcript = useTranscript(ticker, quarter, isOpenToday || agreed === `${ticker} ${quarter}`);
  const left = Math.max(0, MAX_COMPANIES - allowance.companies.length);

  const choose = (next: string) => {
    setFocus(null);
    // Whoever is following a word wants to see it in the next call as well.
    setView(view === "text" && query.trim() ? "text" : "summary");
    onChange({ quarter: next });
  };
  const showTurn = ({ quarter: cited, turn }: Cite) => {
    setQuery("");
    setFocus({ quarter: cited, turn, from: quarter! });
    setView("text");
    if (cited !== quarter) onChange({ quarter: cited });
  };
  const backToSummary = (from: string) => {
    setFocus(null);
    setView("summary");
    if (from !== quarter) onChange({ quarter: from });
  };
  const agree = () => {
    remember(ticker);
    setAgreed(`${ticker} ${quarter}`);
  };

  const listed = periods.data?.find((p) => quarterKey(p) === quarter);
  const opened = transcript.data?.outcome === "ready" ? transcript.data : null;

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[19rem_minmax(0,1fr)]">
      {/* Above the panel beside it: the suggestions drop over it. */}
      <MaterialPanel className="relative z-20 min-w-0 space-y-4 lg:sticky lg:top-20">
        <TickerPicker
          key={ticker}
          value={ticker}
          onPick={(t) => {
            setQuery("");
            onChange({ ticker: t, quarter: null });
          }}
        />
        <p className="text-xs leading-relaxed text-mist" aria-live="polite">
          <span className="font-medium text-snow-peak">
            {left} of {MAX_COMPANIES} companies left today
          </span>
          <br />
          Renews at {renewal(allowance)}, your time
          {allowance.companies.length > 0 ? (
            <>
              <br />
              Open today: {allowance.companies.join(", ")}
            </>
          ) : null}
        </p>
        {ticker ? <Quarters query={periods} chosen={quarter} ticker={ticker} onChoose={choose} /> : null}
      </MaterialPanel>

      {!ticker ? (
        <Message icon={<MessageSquareText />} title="Pick a company" text="Search for one to see its last eight earnings calls. Looking through the list is free.">
          {recent.length > 0 ? (
            <div className="flex flex-wrap justify-center gap-2">
              {recent.map((t) => (
                <Button key={t} variant="outline" size="sm" className="font-mono" onClick={() => onChange({ ticker: t, quarter: null })}>
                  {t}
                </Button>
              ))}
            </div>
          ) : null}
        </Message>
      ) : !quarter ? (
        <Message
          icon={<FileText />}
          title={`Choose a quarter of ${profile.data?.name ?? ticker}`}
          text={isOpenToday ? "This company is open today: all its quarters are free." : `Opening the first one uses 1 of your ${MAX_COMPANIES} companies for today.`}
        />
      ) : opened ? (
        <Opened
          transcript={opened}
          name={profile.data?.name}
          reported={listed?.reported ?? null}
          view={view}
          onView={(next) => {
            setFocus(null);
            setView(next);
          }}
          focus={focus?.quarter === quarter ? focus : null}
          onCite={showTurn}
          onBack={backToSummary}
          query={query}
          onQuery={setQuery}
        />
      ) : transcript.isFetching ? (
        <Opening label={`${ticker} ${labelOf(quarter)}`} saved={listed?.saved ?? false} />
      ) : transcript.isError ? (
        <Refused outcome="error" ticker={ticker} quarter={quarter} allowance={allowance} onRetry={() => transcript.refetch()} />
      ) : transcript.data && transcript.data.outcome !== "ready" ? (
        <Refused outcome={transcript.data.outcome} ticker={ticker} quarter={quarter} allowance={allowance} onRetry={() => transcript.refetch()} />
      ) : left === 0 ? (
        <Refused outcome="no_credits" ticker={ticker} quarter={quarter} allowance={allowance} />
      ) : (
        <Message
          icon={<FileText />}
          title={`Open ${ticker} ${labelOf(quarter)}?`}
          text={`It uses 1 of the ${left} ${left === 1 ? "company" : "companies"} you have left today. After that, every quarter of ${ticker} is free until ${renewal(allowance)}. If the transcript does not exist, nothing is spent.`}
        >
          <Button onClick={agree}>Open {ticker}</Button>
        </Message>
      )}
    </div>
  );
}

function labelOf(quarter: string): string {
  const period = parseQuarterKey(quarter);
  return period ? quarterLabel(period) : quarter;
}

function Quarters({
  query,
  chosen,
  ticker,
  onChoose,
}: {
  query: ReturnType<typeof useTranscriptPeriods>;
  chosen: string | null;
  ticker: string;
  onChoose: (quarter: string) => void;
}) {
  if (query.isLoading) {
    return (
      <div className="flex gap-2 overflow-hidden lg:flex-col lg:gap-1" aria-busy="true" aria-label="Loading quarters">
        {Array.from({ length: 8 }, (_, i) => (
          <span key={i} className="h-14 w-40 shrink-0 animate-pulse rounded-xl bg-snow-peak/[0.04] motion-reduce:animate-none lg:w-full" />
        ))}
      </div>
    );
  }
  if (query.isError) {
    return (
      <div className="space-y-2" role="alert">
        <p className="text-xs text-mist">The quarters of {ticker} could not be loaded.</p>
        <Button variant="outline" size="sm" onClick={() => query.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  if (!query.data?.length) return <p className="text-xs text-mist">No quarterly results found for {ticker}. Funds and some foreign listings have none.</p>;

  return (
    <nav aria-label={`Fiscal quarters of ${ticker}`}>
      <h3 className="mb-2 text-xs font-medium text-mist">Fiscal quarters</h3>
      {/* A row to swipe on a phone, a column beside the text on a wide screen. */}
      <ul className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1 lg:mx-0 lg:flex-col lg:gap-1 lg:overflow-visible lg:px-0 lg:pb-0">
        {query.data.map((period) => (
          <li key={quarterKey(period)} className="shrink-0 lg:shrink">
            <QuarterButton period={period} active={quarterKey(period) === chosen} onClick={() => onChoose(quarterKey(period))} />
          </li>
        ))}
      </ul>
    </nav>
  );
}

function QuarterButton({ period, active, onClick }: { period: ListedPeriod; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "true" : undefined}
      className={cn(
        "w-full min-w-40 rounded-xl px-3 py-2 text-left ring-1 ring-inset transition-colors duration-150",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sunset-orange/60",
        active ? "bg-sunset-orange/12 ring-sunset-orange/30" : "ring-wolf-border/50 hover:bg-snow-peak/[0.04] lg:ring-transparent"
      )}
    >
      <span className="flex items-center justify-between gap-3">
        <span className={cn("text-[13px] font-semibold tabular-nums", active ? "text-sunset-orange" : "text-snow-peak")}>{quarterLabel(period)}</span>
        {period.summary ? (
          <span className="rounded-md bg-sunset-orange/12 px-1.5 py-0.5 text-[10px] font-medium text-sunset-orange">Summary</span>
        ) : period.saved ? (
          <span className="text-[10px] text-mist">Saved</span>
        ) : null}
      </span>
      <span className="mt-0.5 block text-[11px] tabular-nums text-mist">
        {period.reported ? `Reported ${dayOf(period.reported)}` : `Ended ${monthOf(period.ended)}`}
      </span>
    </button>
  );
}

function Opened({
  transcript,
  name,
  reported,
  view,
  onView,
  focus,
  onCite,
  onBack,
  query,
  onQuery,
}: {
  transcript: OpenedTranscript;
  name: string | undefined;
  reported: string | null;
  view: View;
  onView: (view: View) => void;
  focus: TurnFocus | null;
  onCite: (cite: Cite) => void;
  onBack: (from: string) => void;
  query: string;
  onQuery: (query: string) => void;
}) {
  const { ticker, summary, turns } = transcript;
  return (
    <MaterialPanel className="min-w-0 space-y-6">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <TickerLogo ticker={ticker} className="h-10 w-10 shrink-0 rounded-xl" />
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold tracking-[-0.015em] text-snow-peak">
              {name ?? ticker} <span className="whitespace-nowrap text-sunset-orange">{quarterLabel(transcript)}</span>
            </h2>
            <p className="text-xs text-mist">Earnings call{reported ? `, results of ${dayOf(reported)}` : ""}</p>
          </div>
        </div>
        <SegmentedTabs items={VIEWS} value={view} onChange={onView} ariaLabel="Summary or full transcript" className="self-start sm:self-auto" />
      </header>

      {view === "text" ? (
        <TranscriptText key={`${ticker} ${quarterKey(transcript)}`} turns={turns} focus={focus} onBack={onBack} query={query} onQuery={onQuery} />
      ) : summary ? (
        <SummaryView summary={summary} onCite={onCite} />
      ) : (
        <div className="flex flex-col items-center gap-3 py-12 text-center">
          <p className="text-sm font-medium text-snow-peak">
            {transcript.summaryFailed ? "The summary could not be loaded" : "There is no summary of this call yet"}
          </p>
          <p className="max-w-sm text-xs leading-relaxed text-mist">The full transcript is here, all {turns.length} turns of it.</p>
          <Button variant="outline" onClick={() => onView("text")}>
            Read the full transcript
          </Button>
        </div>
      )}
    </MaterialPanel>
  );
}

function Opening({ label, saved }: { label: string; saved: boolean }) {
  return (
    <MaterialPanel className="min-w-0 px-6 py-10" aria-busy="true" aria-live="polite">
      <p className="text-sm font-medium text-snow-peak">Opening {label}</p>
      <p className="mt-1 text-xs text-mist">{saved ? "Reading it from Huntr." : "Downloading it for the first time. This can take up to half a minute."}</p>
      <div className="mt-6 h-[3px] w-full overflow-hidden rounded-full bg-wolf-border/50">
        <div className="h-full w-1/3 rounded-full bg-sunset-orange/80 animate-huntr-sweep motion-reduce:w-full motion-reduce:animate-none motion-reduce:bg-sunset-orange/30" />
      </div>
    </MaterialPanel>
  );
}

function Refused({
  outcome,
  ticker,
  quarter,
  allowance,
  onRetry,
}: {
  outcome: OpenFailure;
  ticker: string;
  quarter: string;
  allowance: Allowance;
  onRetry?: () => void;
}) {
  const at = renewal(allowance);
  const says: Record<OpenFailure, { icon: ReactNode; title: string; text: string; retry?: boolean }> = {
    no_credits: {
      icon: <Clock3 />,
      title: `You have opened your ${MAX_COMPANIES} companies for today`,
      text: `${allowance.companies.join(", ")} stay open, with all their quarters. You can open ${ticker} from ${at}.`,
    },
    no_downloads: {
      icon: <Clock3 />,
      title: `You have made your ${MAX_DOWNLOADS} new downloads for today`,
      text: `This one is not in Huntr yet. Quarters marked Saved or Summary still open; new ones, from ${at}. No company was spent.`,
    },
    cap_reached: {
      icon: <Hourglass />,
      title: "Huntr has no new downloads left today",
      text: `The limit is shared by everyone and renews at ${at}. Quarters marked Saved or Summary still open. No company was spent.`,
    },
    limit: {
      icon: <Hourglass />,
      title: "The transcript provider is not taking requests right now",
      text: "Quarters marked Saved or Summary still open. No company was spent.",
      retry: true,
    },
    missing: {
      icon: <CalendarX2 />,
      title: `There is no transcript of ${ticker} ${labelOf(quarter)}`,
      text: "The provider does not have this call. A recent one can take a few days, so Huntr looks again after 24 hours. No company was spent.",
    },
    error: {
      icon: <AlertTriangle />,
      title: "The transcript could not be opened",
      text: "Something failed on the way. If nothing was delivered, no company is spent.",
      retry: true,
    },
  };
  const { icon, title, text, retry } = says[outcome];
  return (
    <Message icon={icon} title={title} text={text} alert>
      {retry && onRetry ? (
        <Button variant="outline" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </Message>
  );
}

function Message({ icon, title, text, alert, children }: { icon: ReactNode; title: string; text: string; alert?: boolean; children?: ReactNode }) {
  return (
    <MaterialPanel className="flex min-w-0 flex-col items-center gap-3 px-6 py-14 text-center" role={alert ? "alert" : undefined}>
      <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-sunset-orange/10 text-sunset-orange [&>svg]:h-5 [&>svg]:w-5" aria-hidden>
        {icon}
      </span>
      <h2 className="text-base font-semibold tracking-[-0.01em] text-snow-peak">{title}</h2>
      <p className="max-w-md text-xs leading-relaxed text-mist">{text}</p>
      {children}
    </MaterialPanel>
  );
}
