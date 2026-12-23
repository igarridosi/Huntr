"use client";

import { Fragment, useMemo, useState } from "react";
import { GitCompareArrows, ShieldCheck } from "lucide-react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { SectionTitle } from "@/components/portfolio/section-title";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { useBatchDailyHistory } from "@/hooks/use-stock-data";
import { analyzeCorrelation, type CorrelationCluster, type PositionRisk } from "@/lib/portfolio/correlation";
import { isFund } from "@/lib/portfolio/sectors";
import { toGicsSector } from "@/lib/screener/sectors";
import { cn } from "@/lib/utils";
import type { EnrichedPosition } from "@/types/portfolio";

type Range = "1M" | "YTD" | "1Y";
const RANGES = [
  { key: "1M", label: "1M" },
  { key: "YTD", label: "YTD" },
  { key: "1Y", label: "1Y" },
] as const;
/** The heatmap stays readable up to here; the rest of the money is small. */
const MAX_TICKERS = 15;

const pct = (f: number) => `${Math.round(f * 100)}%`;

function corrLabel(c: number): string {
  if (c >= 0.7) return "Highly correlated";
  if (c >= 0.4) return "Moderately correlated";
  if (c >= 0.1) return "Weakly correlated";
  if (c >= -0.1) return "Independent";
  if (c >= -0.4) return "Weakly inverse";
  return "Inverse";
}

function corrMeaning(c: number): string {
  if (c >= 0.7) return "They rise and fall together: little diversification between them.";
  if (c >= 0.4) return "They move in the same direction more often than not.";
  if (c >= 0.1) return "A slight link: mostly independent.";
  if (c >= -0.1) return "Independent of each other: good diversification.";
  if (c >= -0.4) return "They tend to move in opposite directions: a natural hedge.";
  return "They move strongly in opposite directions: a strong hedge.";
}

function cellColor(c: number): string {
  const v = Math.max(-1, Math.min(1, c));
  const alpha = 0.08 + 0.72 * v * v;
  return v >= 0 ? `rgba(239,68,68,${alpha})` : `rgba(59,130,246,${alpha})`;
}

function cellText(c: number): string {
  const abs = Math.abs(c);
  if (abs >= 0.5) return "#F1F5F9";
  if (abs >= 0.25) return "#CBD5E1";
  return "#64748B";
}

/**
 * The portfolio page's one check-up: how the positions move together,
 * weighted by the money in each (src/lib/portfolio/correlation.ts). It leads
 * with how many independent bets the positions add up to, names the groups
 * that move as one and how much money sits in each, orders the heatmap by
 * those groups so they read as blocks, and sets each position's share of the
 * risk beside its share of the money.
 */
export function PortfolioCorrelation({ positions: all }: { positions: EnrichedPosition[] }) {
  // A fund is many companies at once, and often a young listing on another
  // exchange: how it moves beside one stock says little about either.
  const positions = useMemo(() => all.filter((p) => !isFund(p.profile)), [all]);
  const hasFunds = positions.length < all.length;
  const [range, setRange] = useState<Range>("1Y");

  const top = useMemo(() => [...positions].sort((a, b) => b.weight - a.weight).slice(0, MAX_TICKERS), [positions]);
  const tickers = useMemo(() => top.map((p) => p.ticker.toUpperCase()), [top]);
  const weights = useMemo(() => Object.fromEntries(top.map((p) => [p.ticker.toUpperCase(), p.weight])), [top]);
  const sectors = useMemo(
    () => Object.fromEntries(top.map((p) => [p.ticker.toUpperCase(), toGicsSector(p.profile?.sector)])),
    [top]
  );

  const { data: history = {}, isLoading } = useBatchDailyHistory(tickers, range, tickers.length > 1);
  const analysis = useMemo(() => analyzeCorrelation(tickers, weights, history), [tickers, weights, history]);
  const ready = !isLoading && analysis.effectiveBets != null;

  const clusterName = (c: CorrelationCluster) => {
    const s = sectors[c.tickers[0]];
    return s && c.tickers.every((t) => sectors[t] === s) ? s : `Around ${c.tickers[0]}`;
  };

  return (
    <Card>
      <CardHeader className="px-5 pb-2 pt-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <SectionTitle
            icon={GitCompareArrows}
            title="How your portfolio moves"
            description={`Whether your positions are separate bets, or one bet under several names.${
              positions.length > MAX_TICKERS ? ` Your ${MAX_TICKERS} largest positions.` : ""
            }${hasFunds ? " Funds are left out." : ""}`}
          />
          {positions.length > 1 ? (
            <SegmentedTabs items={RANGES} value={range} onChange={setRange} ariaLabel="Correlation window" size="sm" />
          ) : null}
        </div>
      </CardHeader>

      <CardContent className="pt-2">
        {positions.length < 2 ? (
          <p className="text-xs text-mist">{hasFunds ? "Add at least two stocks" : "Add at least two positions"} to see how they move together.</p>
        ) : (
          // Two columns: on the left the verdict (the three figures, then the
          // groups that move as one); on the right the evidence to study, the
          // matrix beside the risk bars. Stacked on narrower screens.
          <div className="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] xl:gap-0">
            <div className="min-w-0 space-y-6 xl:border-r xl:border-wolf-border/25 xl:pr-8">
              <Headline
                ready={ready}
                loading={isLoading}
                bets={analysis.effectiveBets}
                count={analysis.analysed.length}
                top={analysis.clusters[0] ? { cluster: analysis.clusters[0], name: clusterName(analysis.clusters[0]) } : null}
                weighted={analysis.weightedCorrelation}
                hasFunds={hasFunds}
              />

              <section aria-labelledby="pc-groups" className="min-w-0">
                <SubTitle id="pc-groups">Move together</SubTitle>
                {!ready ? (
                  <Skeleton className="h-32 w-full rounded-lg" />
                ) : (
                  <Groups
                    clusters={analysis.clusters}
                    name={clusterName}
                    loners={analysis.loners}
                    weights={Object.fromEntries(analysis.risks.map((r) => [r.ticker, r.weight]))}
                    hedge={analysis.bestHedge}
                  />
                )}
              </section>
            </div>

            <div className="min-w-0 xl:pl-8">
              <div className="mx-auto grid w-full grid-cols-1 items-start justify-center gap-8 2xl:grid-cols-[minmax(0,max-content)_minmax(16rem,22rem)] 2xl:gap-0">
                <section aria-labelledby="pc-map" className="min-w-0 2xl:pr-8">
                  <SubTitle id="pc-map" center>Every pair, grouped</SubTitle>
                  {isLoading ? (
                    <Skeleton className="mx-auto h-80 w-full max-w-[34rem] rounded-lg" />
                  ) : (
                    <Heatmap order={analysis.order} corr={analysis.corr} clusters={analysis.clusters} />
                  )}
                </section>

                <section
                  aria-labelledby="pc-risk"
                  className="mx-auto w-full min-w-0 max-w-[34rem] 2xl:max-w-none 2xl:self-stretch 2xl:border-l 2xl:border-wolf-border/25 2xl:pl-8"
                >
                  <SubTitle id="pc-risk">Money against risk</SubTitle>
                  {!ready ? <Skeleton className="h-64 w-full rounded-lg" /> : <RiskShares risks={analysis.risks} />}
                </section>
              </div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SubTitle({ id, center, children }: { id: string; center?: boolean; children: React.ReactNode }) {
  return (
    <h3 id={id} className={cn("mb-3 text-[10px] font-semibold uppercase tracking-[0.1em] text-mist", center && "lg:text-center")}>
      {children}
    </h3>
  );
}

// ── Headline ───────────────────────────────────────────────────────────────

function Headline({
  ready,
  loading,
  bets,
  count,
  top,
  weighted,
  hasFunds,
}: {
  ready: boolean;
  loading: boolean;
  bets: number | null;
  count: number;
  top: { cluster: CorrelationCluster; name: string } | null;
  weighted: number | null;
  hasFunds: boolean;
}) {
  if (loading) {
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 xl:grid-cols-1">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-[5.5rem] rounded-lg" />
        ))}
      </div>
    );
  }
  if (!ready || bets == null) {
    return <p className="text-xs text-mist">Not enough shared price history yet to compare these positions.</p>;
  }
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 xl:grid-cols-1">
      <Stat
        label="Independent bets"
        value={bets.toFixed(1)}
        unit={`of ${count} positions`}
        tone="neutral"
        note={`Your ${count} positions move like ${bets.toFixed(1)} unrelated ones, once size and volatility count.`}
      />
      <Stat
        label="Largest group"
        value={top ? pct(top.cluster.weight) : "None"}
        unit={top ? (hasFunds ? "of your money in stocks" : "of your money") : undefined}
        tone={!top ? "good" : top.cluster.weight >= 0.4 ? "bad" : top.cluster.weight >= 0.2 ? "neutral" : "good"}
        note={
          top
            ? `${top.cluster.tickers.join(", ")} move together (${top.name}).`
            : "No two positions move closely enough together to count as one bet."
        }
      />
      <Stat
        label="Correlation, by money"
        value={weighted != null ? weighted.toFixed(2) : "–"}
        tone={weighted == null ? "neutral" : weighted < 0.2 ? "good" : weighted < 0.4 ? "neutral" : "bad"}
        note={
          weighted != null
            ? `${corrLabel(weighted)} on average, with your largest positions counting most.`
            : "Not enough history to weigh the pairs."
        }
      />
    </div>
  );
}

const TONE = { good: "text-bullish", neutral: "text-snow-peak", bad: "text-bearish" } as const;

function Stat({
  label,
  value,
  unit,
  note,
  tone,
}: {
  label: string;
  value: string;
  unit?: string;
  note: string;
  tone: keyof typeof TONE;
}) {
  return (
    <div className="rounded-lg bg-snow-peak/[0.025] px-3.5 py-3 ring-1 ring-inset ring-wolf-border/35">
      <p className="text-[11px] text-mist">{label}</p>
      <p className="mt-1 flex items-baseline gap-1.5">
        <span className={cn("font-mono text-2xl font-semibold tabular-nums leading-none", TONE[tone])}>{value}</span>
        {unit ? <span className="text-[11px] text-mist/70">{unit}</span> : null}
      </p>
      <p className="mt-1.5 text-[11px] leading-snug text-mist/75">{note}</p>
    </div>
  );
}

// ── Groups ─────────────────────────────────────────────────────────────────

function Groups({
  clusters,
  name,
  loners,
  weights,
  hedge,
}: {
  clusters: CorrelationCluster[];
  name: (c: CorrelationCluster) => string;
  loners: string[];
  weights: Record<string, number>;
  hedge: { a: string; b: string; corr: number } | null;
}) {
  const lonersWeight = loners.reduce((s, t) => s + (weights[t] ?? 0), 0);
  return (
    <div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-1">
      {clusters.map((c) => (
        <div key={c.tickers.join()} className="rounded-lg px-3 py-2.5 ring-1 ring-inset ring-bearish/25 bg-bearish/[0.04]">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[12px] font-medium text-snow-peak">{name(c)}</span>
            <span className="shrink-0 font-mono text-[12px] tabular-nums text-snow-peak">{pct(c.weight)}</span>
          </div>
          <p className="mt-1 font-mono text-[11px] text-mist">{c.tickers.join(" · ")}</p>
          <p className="mt-0.5 text-[10.5px] text-mist/65">Average correlation {c.corr.toFixed(2)}</p>
        </div>
      ))}
      {loners.length > 0 ? (
        <div className="rounded-lg px-3 py-2.5 ring-1 ring-inset ring-wolf-border/35">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[12px] font-medium text-snow-peak">{clusters.length > 0 ? "On their own" : "All on their own"}</span>
            <span className="font-mono text-[12px] tabular-nums text-snow-peak">{pct(lonersWeight)}</span>
          </div>
          <p className="mt-1 font-mono text-[11px] leading-relaxed text-mist">{loners.join(" · ")}</p>
        </div>
      ) : null}
      </div>
      {hedge ? (
        <p className="mt-2.5 flex gap-1.5 text-[11px] leading-snug text-mist/80">
          <ShieldCheck className="mt-px h-3.5 w-3.5 shrink-0 text-glacier" />
          {hedge.corr < -0.1 ? (
            <span>
              Best hedge: <span className="font-mono text-snow-peak">{hedge.a}</span> and{" "}
              <span className="font-mono text-snow-peak">{hedge.b}</span> move in opposite directions ({hedge.corr.toFixed(2)}).
            </span>
          ) : (
            <span>
              No position hedges another: the lowest pair, <span className="font-mono text-snow-peak">{hedge.a}</span> and{" "}
              <span className="font-mono text-snow-peak">{hedge.b}</span>, is {hedge.corr.toFixed(2)}.
            </span>
          )}
        </p>
      ) : null}
    </div>
  );
}

// ── Heatmap ────────────────────────────────────────────────────────────────

/** The matrix in cluster order, with a gap where one group ends, so each group reads as a block on the diagonal. */
function Heatmap({
  order,
  corr,
  clusters,
}: {
  order: string[];
  corr: Record<string, Record<string, number>>;
  clusters: CorrelationCluster[];
}) {
  const groupOf = useMemo(() => {
    const m = new Map<string, number>();
    clusters.forEach((c, i) => c.tickers.forEach((t) => m.set(t, i)));
    return m;
  }, [clusters]);
  // A gap before a ticker that starts a new cluster, or that ends the clusters.
  const gapBefore = (i: number) => i > 0 && groupOf.get(order[i]) !== groupOf.get(order[i - 1]);

  return (
    // Scrolls only where it may not fit: a scrolling box also clips the
    // hover tooltips, which on a desktop have room to spill over the card.
    <div className="pb-1 max-lg:overflow-x-auto">
      <div className="mx-auto w-max">
        <div className="flex items-end gap-[3px] pl-12">
          {order.map((t, j) => (
            <Fragment key={t}>
              {gapBefore(j) ? <span className="w-1.5 shrink-0" /> : null}
              <span className="w-8 shrink-0 text-center font-mono text-[9px] text-mist/70">
                <span className="inline-block rotate-180 leading-none [writing-mode:vertical-rl]">{t}</span>
              </span>
            </Fragment>
          ))}
        </div>
        <div className="mt-1 space-y-[3px]">
          {order.map((row, i) => (
            <Fragment key={row}>
              {gapBefore(i) ? <div className="h-1.5" /> : null}
              <div className="flex items-center gap-[3px]">
                <span className="w-12 shrink-0 pr-2 text-right font-mono text-[9px] text-mist/70">{row}</span>
                {order.map((col, j) => {
                  const v = corr[row]?.[col];
                  const diag = i === j;
                  const has = typeof v === "number" && Number.isFinite(v);
                  const sameGroup = !diag && groupOf.has(row) && groupOf.get(row) === groupOf.get(col);
                  return (
                    <Fragment key={col}>
                      {gapBefore(j) ? <span className="w-1.5 shrink-0" /> : null}
                      <span
                        className={cn(
                          "group/cell relative flex h-8 w-8 shrink-0 items-center justify-center rounded",
                          sameGroup && "ring-1 ring-inset ring-bearish/50"
                        )}
                        style={{ backgroundColor: diag ? "rgba(51,65,85,0.25)" : has ? cellColor(v) : "rgba(30,41,59,0.3)" }}
                      >
                        <span
                          className="select-none font-mono text-[9.5px] tabular-nums"
                          style={{ color: diag ? "#475569" : has ? cellText(v) : "#334155" }}
                        >
                          {diag ? "" : has ? v.toFixed(2) : "·"}
                        </span>
                        {!diag ? (
                          <span
                            role="tooltip"
                            className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-2 w-52 -translate-x-1/2 rounded-lg bg-wolf-black/95 px-3 py-2.5 text-left opacity-0 shadow-xl ring-1 ring-inset ring-wolf-border/60 transition-opacity group-hover/cell:opacity-100"
                          >
                            <span className="mb-1 block font-mono text-[11px] font-semibold text-snow-peak">
                              {row} and {col}
                            </span>
                            {has ? (
                              <>
                                <span className="block text-[10.5px] text-snow-peak/85">
                                  {v.toFixed(2)} · {corrLabel(v)}
                                </span>
                                <span className="mt-1 block text-[10.5px] leading-relaxed text-mist/75">{corrMeaning(v)}</span>
                              </>
                            ) : (
                              <span className="block text-[10.5px] text-mist/60">Not enough shared history.</span>
                            )}
                          </span>
                        ) : null}
                      </span>
                    </Fragment>
                  );
                })}
              </div>
            </Fragment>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-2 pl-12 text-[10px] text-mist/60">
          <span className="font-mono text-blue-400">−1</span>
          <span className="h-1.5 w-28 rounded-full bg-gradient-to-r from-blue-500/80 via-transparent to-red-500/80" />
          <span className="font-mono text-red-400">+1</span>
          <span className="ml-1">Opposite · independent · lockstep</span>
        </div>
      </div>
    </div>
  );
}

// ── Money against risk ─────────────────────────────────────────────────────

/** Each position's share of the money beside its share of the portfolio's swings, largest risk first. */
function RiskShares({ risks }: { risks: PositionRisk[] }) {
  const max = Math.max(...risks.map((r) => Math.max(r.weight, r.risk)), 0.01);
  return (
    <div>
      <ul className="space-y-2">
        {risks.map((r) => {
          const heavier = r.risk > r.weight * 1.25 && r.risk - r.weight > 0.01;
          const lighter = r.risk < r.weight * 0.75 && r.weight - r.risk > 0.01;
          const riskColor = heavier ? "bg-bearish" : lighter ? "bg-bullish" : "bg-mist/70";
          return (
            <li key={r.ticker} className="grid grid-cols-[3rem_minmax(0,1fr)_5.5rem] items-center gap-2">
              <span className="font-mono text-[11px] text-snow-peak">{r.ticker}</span>
              <span className="space-y-[3px]" aria-hidden>
                <span className="block h-1.5 rounded-full bg-snow-peak/25" style={{ width: `${(Math.max(0, r.weight) / max) * 100}%` }} />
                <span className={cn("block h-1.5 rounded-full", riskColor)} style={{ width: `${(Math.max(0, r.risk) / max) * 100}%` }} />
              </span>
              <span className="text-right font-mono text-[10.5px] tabular-nums text-mist">
                {pct(r.weight)} <span className="text-mist/50">→</span>{" "}
                <span className={cn(heavier ? "text-bearish" : lighter ? "text-bullish" : "text-snow-peak")}>{pct(r.risk)}</span>
              </span>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-[10.5px] leading-snug text-mist/65">
        Grey is the share of your money, the bar below it the share of the portfolio&apos;s swings it causes. Red carries more risk
        than money, green less: it steadies the rest.
      </p>
    </div>
  );
}
