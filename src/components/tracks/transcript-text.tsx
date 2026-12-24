"use client";

import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ArrowLeft, ChevronDown, ChevronUp, List, Search, X } from "lucide-react";
import type { SpeakerRole, TranscriptTurn } from "@/types/transcript";
import { MIN_QUERY, searchTurns, type Phrase, type Span } from "@/lib/transcripts/search";
import { paragraphs } from "@/lib/transcripts/turns";
import { cn } from "@/lib/utils";

/** The turn a citation led to, and the quarter whose summary cited it. */
export interface TurnFocus {
  quarter: string;
  turn: number;
  from: string;
}

const TONE: Record<SpeakerRole, string> = {
  executive: "text-sunset-orange",
  analyst: "text-glacier",
  operator: "text-mist",
  other: "text-snow-peak",
};

/** The whole call, turn by turn. It is somebody else's text: always written as text, never as HTML. */
export function TranscriptText({
  turns,
  focus,
  onBack,
  query,
  onQuery,
}: {
  turns: TranscriptTurn[];
  focus: TurnFocus | null;
  onBack: (from: string) => void;
  query: string;
  onQuery: (query: string) => void;
}) {
  const focused = useRef<HTMLLIElement | null>(null);
  const current = useRef<HTMLElement | null>(null);
  // A new object on every step, so that Enter returns to the only match too.
  const [step, setStep] = useState({ index: 0 });

  // Typing stays quick: the marks may arrive a moment later.
  const searched = useDeferredValue(query);
  const cut = useMemo(() => turns.map((turn) => paragraphs(turn.text)), [turns]);
  const { found, total, phrases } = useMemo(() => searchTurns(cut, searched), [cut, searched]);

  useEffect(() => {
    current.current?.scrollIntoView({ block: "center" });
  }, [step, searched]);

  const search = (next: string) => {
    setStep({ index: 0 });
    onQuery(next);
  };
  const move = (by: number) => total > 0 && setStep({ index: (step.index + by + total) % total });

  // At once, not smoothly: the turn can be thousands of lines away.
  useEffect(() => {
    if (!focus) return;
    focused.current?.scrollIntoView({ block: "start" });
    focused.current?.focus({ preventScroll: true });
  }, [focus]);

  return (
    // Beside the text where there is room for it, over the text where there is not.
    <div className="@container">
      <div className="space-y-4 @4xl:grid @4xl:grid-cols-[minmax(0,52rem)_minmax(20rem,1fr)] @4xl:gap-x-6 @4xl:space-y-0">
        <SearchPanel
          query={query}
          onQuery={search}
          total={total}
          index={step.index}
          onMove={move}
          onJump={(index) => setStep({ index })}
          phrases={phrases}
          turns={turns}
        />
        <ol className="space-y-2 @4xl:col-start-1 @4xl:row-start-1">
        {turns.map((turn, t) => {
            const isFocused = focus?.turn === turn.n;
            return (
              <li
                key={turn.n}
                ref={isFocused ? focused : undefined}
                tabIndex={isFocused ? -1 : undefined}
                className={cn(
                  "grid scroll-mt-36 gap-x-4 gap-y-1.5 rounded-xl px-3 py-3 focus:outline-none sm:grid-cols-[2rem_minmax(0,1fr)]",
                  isFocused && "bg-sunset-orange/[0.07] ring-1 ring-inset ring-sunset-orange/30"
                )}
              >
                <span className="hidden pt-px text-right font-mono text-[11px] tabular-nums text-mist sm:block" aria-hidden>
                  {turn.n}
                </span>
                <div className="min-w-0 max-w-[75ch]">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
                    <span className="font-mono text-[11px] tabular-nums text-mist sm:hidden" aria-hidden>
                      {turn.n}
                    </span>
                    <span className={cn("font-semibold", TONE[turn.role])}>{turn.speaker}</span>
                    {turn.title && turn.title.toLowerCase() !== turn.speaker.toLowerCase() ? <span className="text-xs text-mist">{turn.title}</span> : null}
                  </p>
                  {isFocused ? (
                    <button
                      type="button"
                      onClick={() => onBack(focus.from)}
                      className="mt-1 inline-flex min-h-8 items-center gap-1.5 text-xs font-medium text-sunset-orange underline-offset-4 hover:underline"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
                      Back to the summary
                    </button>
                  ) : null}
                  {found[t].map(({ text, spans, first }, i) => (
                    <p key={i} className="mt-2 break-words text-sm leading-relaxed text-snow-peak/90">
                      <Marked text={text} spans={spans} active={step.index - first} activeRef={current} />
                    </p>
                  ))}
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}

/** The paragraph with its matches marked, cut into pieces of text: no HTML is ever built. */
function Marked({ text, spans, active, activeRef }: { text: string; spans: Span[]; active: number; activeRef?: RefObject<HTMLElement | null> }) {
  if (spans.length === 0) return text;
  return (
    <>
      {spans.map(([start, end], i) => (
        <Fragment key={start}>
          {text.slice(i === 0 ? 0 : spans[i - 1][1], start)}
          <mark
            ref={i === active ? activeRef : undefined}
            className={cn("rounded-[3px]", i === active ? "bg-sunset-orange text-wolf-black" : "bg-sunset-orange/25 text-snow-peak")}
          >
            {text.slice(start, end)}
          </mark>
        </Fragment>
      ))}
      {text.slice(spans[spans.length - 1][1])}
    </>
  );
}

/**
 * The search and, under it, every sentence that has the word. It stays in
 * sight while the call scrolls. Where it lies over the text the sentences
 * wait behind a button, not to cover what they lead to.
 */
function SearchPanel({
  query,
  onQuery,
  total,
  index,
  onMove,
  onJump,
  phrases,
  turns,
}: {
  query: string;
  onQuery: (query: string) => void;
  total: number;
  index: number;
  onMove: (by: number) => void;
  onJump: (index: number) => void;
  phrases: Phrase[];
  turns: TranscriptTurn[];
}) {
  const input = useRef<HTMLInputElement | null>(null);
  const [isListOpen, setListOpen] = useState(false);
  const isSearching = query.trim().length >= MIN_QUERY;
  const button =
    "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-mist transition-colors hover:bg-snow-peak/[0.06] hover:text-snow-peak focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sunset-orange/60 disabled:pointer-events-none disabled:opacity-40";

  return (
    <div
      role="search"
      className="sticky top-16 z-10 flex max-h-[60dvh] flex-col self-start overflow-hidden rounded-xl border border-wolf-border/60 bg-wolf-surface shadow-lg shadow-wolf-black/30 focus-within:border-sunset-orange/50 lg:top-20 @4xl:col-start-2 @4xl:row-start-1 @4xl:max-h-[calc(100dvh-7rem)] @4xl:shadow-none"
    >
      <div className="flex shrink-0 items-center gap-0.5 pl-3 pr-1">
        <Search className="mr-1.5 h-4 w-4 shrink-0 text-mist" aria-hidden />
        <input
          ref={input}
          type="text"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onMove(e.shiftKey ? -1 : 1);
            } else if (e.key === "Escape") {
              onQuery("");
            }
          }}
          placeholder="Search in this call"
          aria-label="Search in this call"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          className="h-11 min-w-0 flex-1 bg-transparent text-base text-snow-peak placeholder:text-mist/60 focus:outline-none sm:text-sm"
        />
        <span className="shrink-0 px-1 text-xs tabular-nums text-mist" aria-live="polite">
          {!isSearching ? "" : total === 0 ? "No matches" : `${index + 1} of ${total}`}
        </span>
        {query ? (
          <>
            <button
              type="button"
              className={cn(button, "@4xl:hidden", isListOpen && "text-sunset-orange")}
              onClick={() => setListOpen(!isListOpen)}
              disabled={total === 0}
              aria-expanded={isListOpen}
              aria-label="Every sentence with it"
            >
              <List className="h-4 w-4" aria-hidden />
            </button>
            <button type="button" className={button} onClick={() => onMove(-1)} disabled={total === 0} aria-label="Previous match">
              <ChevronUp className="h-4 w-4" aria-hidden />
            </button>
            <button type="button" className={button} onClick={() => onMove(1)} disabled={total === 0} aria-label="Next match">
              <ChevronDown className="h-4 w-4" aria-hidden />
            </button>
            <button
              type="button"
              className={button}
              onClick={() => {
                onQuery("");
                input.current?.focus();
              }}
              aria-label="Clear the search"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </>
        ) : null}
      </div>
      {phrases.length > 0 ? (
        <Phrases
          phrases={phrases}
          turns={turns}
          index={index}
          onJump={(next) => {
            setListOpen(false);
            onJump(next);
          }}
          isOpen={isListOpen}
        />
      ) : (
        <p className="hidden border-t border-wolf-border/50 px-4 py-4 text-xs leading-relaxed text-mist @4xl:block">
          {isSearching ? "Nobody says it in this call." : "Type a word to see every sentence that has it, and who said it."}
        </p>
      )}
    </div>
  );
}

function Phrases({
  phrases,
  turns,
  index,
  onJump,
  isOpen,
}: {
  phrases: Phrase[];
  turns: TranscriptTurn[];
  index: number;
  onJump: (index: number) => void;
  /** Only where it lies over the text; beside it, it is always there. */
  isOpen: boolean;
}) {
  const list = useRef<HTMLUListElement | null>(null);
  const active = useRef<HTMLLIElement | null>(null);

  // Only the list moves: scrollIntoView would take the page along.
  useEffect(() => {
    const [box, item] = [list.current, active.current];
    if (!box || !item) return;
    const [top, bottom] = [item.offsetTop, item.offsetTop + item.offsetHeight];
    if (top < box.scrollTop) box.scrollTop = top;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
  }, [index, phrases, isOpen]);

  return (
    <ul
      ref={list}
      aria-label="Sentences with it"
      className={cn("relative min-h-0 overflow-y-auto overscroll-contain border-t border-wolf-border/50 p-1.5", !isOpen && "hidden @4xl:block")}
    >
      {phrases.map(({ turn, text, spans, first }) => {
        const isActive = index >= first && index < first + spans.length;
        const { n, speaker, role } = turns[turn];
        return (
          <li key={first} ref={isActive ? active : undefined}>
            <button
              type="button"
              onClick={() => onJump(first)}
              aria-current={isActive ? "true" : undefined}
              className={cn(
                "w-full rounded-lg px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sunset-orange/60",
                isActive ? "bg-sunset-orange/10" : "hover:bg-snow-peak/[0.04]"
              )}
            >
              <span className="flex items-baseline gap-2 text-[11px]">
                <span className="font-mono tabular-nums text-mist">{n}</span>
                <span className={cn("truncate font-semibold", TONE[role])}>{speaker}</span>
              </span>
              <span className="mt-1 block break-words text-[13px] leading-relaxed text-snow-peak/90">
                <Marked text={text} spans={spans} active={index - first} />
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
