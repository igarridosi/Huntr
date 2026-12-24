"use client";

import type { ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { parseQuarterKey, quarterLabel } from "@/lib/transcripts/periods";
import type { Cite, Point, TranscriptSummary } from "@/lib/transcripts/summary";
import { cn } from "@/lib/utils";

type OnCite = (cite: Cite) => void;

const labelOf = (quarter: string) => {
  const period = parseQuarterKey(quarter);
  return period ? quarterLabel(period) : quarter;
};

/** What the call said, each point one tap from the words it rests on. */
export function SummaryView({ summary, onCite }: { summary: TranscriptSummary; onCite: OnCite }) {
  const { conclusion, metrics, beneathTheSurface, openQuestions, watchNext, quarter, previousQuarter } = summary;
  return (
    <div className="space-y-8">
      <PointView point={conclusion} onCite={onCite} className="max-w-[65ch] text-lg leading-snug tracking-[-0.01em] text-snow-peak" />

      <Section title="The figures">
        <table className="w-full table-fixed text-left text-sm">
          <thead>
            <tr className="border-b border-wolf-border/60 text-xs text-mist">
              <th scope="col" className="w-[34%] py-2 pr-3 font-medium">Metric</th>
              <th scope="col" className="py-2 pr-3 font-medium">{previousQuarter ? labelOf(previousQuarter) : "Quarter before"}</th>
              <th scope="col" className="py-2 font-medium">{labelOf(quarter)}</th>
            </tr>
          </thead>
          <tbody>
            {metrics.map((metric, i) => (
              <tr key={i} className="border-b border-wolf-border/30 align-top last:border-0">
                <th scope="row" className="break-words py-2.5 pr-3 font-normal text-mist">{metric.name}</th>
                <td className="py-2.5 pr-3"><Cell point={metric.previous} onCite={onCite} className="text-mist" /></td>
                <td className="py-2.5"><Cell point={metric.current} onCite={onCite} className="font-medium text-snow-peak" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="Easy to miss">
        <Points points={beneathTheSurface} onCite={onCite} />
      </Section>

      <Section title="Left unanswered">
        {openQuestions.length > 0 ? (
          <Points points={openQuestions} onCite={onCite} />
        ) : (
          <p className="text-sm text-mist">Nothing stood out: the questions asked got an answer.</p>
        )}
      </Section>

      <Section title="What to watch next quarter">
        <div className="grid gap-6 md:grid-cols-2">
          <Signals icon={<ArrowUpRight />} tone="text-bullish" title="Good signs" points={watchNext.good} onCite={onCite} />
          <Signals icon={<ArrowDownRight />} tone="text-bearish" title="Bad signs" points={watchNext.bad} onCite={onCite} />
        </div>
      </Section>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-3 text-[0.95rem] font-semibold tracking-[-0.01em] text-snow-peak">{title}</h3>
      {children}
    </section>
  );
}

function Signals({ icon, tone, title, points, onCite }: { icon: ReactNode; tone: string; title: string; points: Point[]; onCite: OnCite }) {
  return (
    <div>
      <h4 className={cn("mb-2 flex items-center gap-1.5 text-xs font-semibold [&>svg]:h-3.5 [&>svg]:w-3.5", tone)}>
        {icon}
        {title}
      </h4>
      <Points points={points} onCite={onCite} />
    </div>
  );
}

function Points({ points, onCite }: { points: Point[]; onCite: OnCite }) {
  return (
    <ul className="space-y-4">
      {points.map((point, i) => (
        <li key={i}>
          <PointView point={point} onCite={onCite} className="max-w-[70ch] text-sm leading-relaxed text-snow-peak/90" />
        </li>
      ))}
    </ul>
  );
}

function Cell({ point, onCite, className }: { point: Point | null; onCite: OnCite; className: string }) {
  return point ? <PointView point={point} onCite={onCite} className={cn("break-words tabular-nums", className)} /> : <span className="text-mist" aria-label="Not given">—</span>;
}

function PointView({ point, onCite, className }: { point: Point; onCite: OnCite; className: string }) {
  return (
    <div>
      <p className={className}>{point.text}</p>
      {point.calculated?.map(({ value, operation }, i) => (
        <p key={i} className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-mist">
          <span className="rounded-md bg-golden-hour/12 px-1.5 py-0.5 font-medium text-golden-hour">Calculated</span>
          <span className="break-words font-mono tabular-nums">
            {operation.replace(/\*/g, "×").replace(/ - /g, " − ")} = {value}
          </span>
        </p>
      ))}
      <p className="mt-1.5 flex flex-wrap gap-1">
        {point.cites.map((cite, i) => (
          <button
            key={i}
            type="button"
            onClick={() => onCite(cite)}
            aria-label={`Read turn ${cite.turn} of ${labelOf(cite.quarter)}`}
            className="min-h-6 rounded-md px-1.5 text-[11px] tabular-nums text-mist ring-1 ring-inset ring-wolf-border/60 transition-colors duration-150 hover:text-sunset-orange hover:ring-sunset-orange/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sunset-orange/60"
          >
            {labelOf(cite.quarter)}, turn {cite.turn}
          </button>
        ))}
      </p>
    </div>
  );
}
