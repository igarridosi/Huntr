"use client";

import { useEffect, useRef } from "react";
import { ArrowLeft } from "lucide-react";
import type { SpeakerRole, TranscriptTurn } from "@/types/transcript";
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
export function TranscriptText({ turns, focus, onBack }: { turns: TranscriptTurn[]; focus: TurnFocus | null; onBack: (from: string) => void }) {
  const focused = useRef<HTMLLIElement | null>(null);

  // At once, not smoothly: the turn can be thousands of lines away.
  useEffect(() => {
    if (!focus) return;
    focused.current?.scrollIntoView({ block: "start" });
    focused.current?.focus({ preventScroll: true });
  }, [focus]);

  return (
    <ol className="space-y-2">
      {turns.map((turn) => {
        const isFocused = focus?.turn === turn.n;
        return (
          <li
            key={turn.n}
            ref={isFocused ? focused : undefined}
            tabIndex={isFocused ? -1 : undefined}
            className={cn(
              "grid scroll-mt-24 gap-x-4 gap-y-1.5 rounded-xl px-3 py-3 focus:outline-none sm:grid-cols-[2rem_minmax(0,1fr)]",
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
              {paragraphs(turn.text).map((paragraph, i) => (
                <p key={i} className="mt-2 break-words text-sm leading-relaxed text-snow-peak/90">
                  {paragraph}
                </p>
              ))}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
