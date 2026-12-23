"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { LayoutGrid } from "lucide-react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { TickerLogo } from "@/components/ui/ticker-logo";
import { useStoredChoice } from "@/components/insights/use-stored-choice";
import { SectionTitle } from "@/components/portfolio/section-title";
import { sectorGroups } from "@/lib/portfolio/sectors";
import { treemap, type Rect } from "@/lib/portfolio/treemap";
import { cn, formatPercent } from "@/lib/utils";
import type { EnrichedPosition } from "@/types/portfolio";

type Mode = "today" | "all";
const MODES = [
  { key: "today" as const, label: "Today" },
  { key: "all" as const, label: "Unrealized" },
];
const MODE_KEYS: readonly Mode[] = ["today", "all"];
/** The change that gets the strongest colour; beyond it a tile only repeats itself. */
const FULL_COLOR: Record<Mode, number> = { today: 0.03, all: 0.8 };
/** Rows of each list under the map. */
const ROWS = 7;

/** Sectors by the names `sectorGroups` gives, each some 30° of hue from the next. */
const SECTOR_COLORS: Record<string, string> = {
  Energy: "#EF4444",
  "Consumer Discretionary": "#F59E0B",
  Utilities: "#FACC15",
  Materials: "#84CC16",
  "Consumer Staples": "#22C55E",
  "Real Estate": "#14B8A6",
  Financials: "#06B6D4",
  "Information Technology": "#3B82F6",
  Industrials: "#6366F1",
  "Communication Services": "#A855F7",
  Funds: "#F0ABFC",
  "Health Care": "#EC4899",
  Unknown: "#64748B",
};

const signed = (value: number) => `${value >= 0 ? "+" : ""}${formatPercent(value, 2)}`;
const share = (weight: number) => `${(weight * 100).toFixed(1)}%`;

/** From the card's own colour towards green or red, so it works in both themes. */
function tileColor(change: number, mode: Mode): string {
  if (Math.abs(change) < 0.00005) return "color-mix(in srgb, var(--color-mist) 14%, var(--color-wolf-surface))";
  const strength = 12 + 38 * Math.min(1, Math.abs(change) / FULL_COLOR[mode]);
  return `color-mix(in srgb, var(--color-${change > 0 ? "bullish" : "bearish"}) ${strength.toFixed(0)}%, var(--color-wolf-surface))`;
}

/**
 * The portfolio at a glance: every position as a tile, its size the money in
 * it and its colour how it is doing, over the sectors and the largest
 * positions in two short lists.
 */
export function PortfolioMap({ positions, isLoading }: { positions: EnrichedPosition[]; isLoading: boolean }) {
  const [mode, setMode] = useStoredChoice<Mode>("huntr:portfolio-map", MODE_KEYS, "all");
  const priced = useMemo(
    () => positions.filter((p) => p.market_value > 0).sort((a, b) => b.market_value - a.market_value),
    [positions]
  );
  const sectors = useMemo(() => sectorGroups(priced), [priced]);
  const shownSectors = sectors.length > ROWS ? sectors.slice(0, ROWS - 1) : sectors;
  const otherSectors = sectors.slice(shownSectors.length);

  return (
    <Card className="flex flex-col xl:h-full">
      <CardHeader className="px-5 pb-2 pt-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SectionTitle icon={LayoutGrid} title="Portfolio Map" description="Size is weight, colour is return" />
          <SegmentedTabs items={MODES} value={mode} onChange={setMode} ariaLabel="What the colours show" size="sm" />
        </div>
      </CardHeader>
      <CardContent className="mt-2 flex flex-1 flex-col gap-4">
        {isLoading ? (
          <MapSkeleton />
        ) : priced.length === 0 ? (
          <p className="text-xs text-mist/70">{positions.length === 0 ? "No positions" : "No prices right now."}</p>
        ) : (
          <>
            <Tiles positions={priced} mode={mode} />

            <div>
              <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full" aria-hidden>
                {sectors.map((s) => (
                  <span key={s.sector} style={{ width: `${s.weight * 100}%`, backgroundColor: SECTOR_COLORS[s.sector] }} />
                ))}
              </div>
              <div className="mt-3 grid grid-cols-1 gap-x-4 gap-y-4 sm:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]">
                <section aria-label="Sectors">
                  <ul className="space-y-1.5">
                    {shownSectors.map((s) => {
                      const change = mode === "today" ? s.todayPct : s.allPct;
                      return (
                        <li key={s.sector} className="flex items-center gap-2 text-[11px] leading-4">
                          <span className="h-2 w-2 shrink-0 rounded-[3px]" style={{ backgroundColor: SECTOR_COLORS[s.sector] }} />
                          <span className="min-w-0 flex-1 truncate text-snow-peak" title={s.sector}>{s.sector}</span>
                          <span className={cn("font-mono text-[10px] tabular-nums", change >= 0 ? "text-bullish" : "text-bearish")}>
                            {signed(change)}
                          </span>
                          <span className="w-10 text-right font-mono tabular-nums text-mist">{share(s.weight)}</span>
                        </li>
                      );
                    })}
                    {otherSectors.length > 0 ? (
                      <li className="flex justify-between gap-2 pl-4 text-[11px] leading-4 text-mist" title={otherSectors.map((s) => s.sector).join(", ")}>
                        <span>{otherSectors.length} more</span>
                        <span className="font-mono tabular-nums">{share(otherSectors.reduce((sum, s) => sum + s.weight, 0))}</span>
                      </li>
                    ) : null}
                  </ul>
                </section>
                <section aria-label="Largest positions" className="sm:border-l sm:border-wolf-border/30 sm:pl-4">
                  <ul className="space-y-1.5">
                    {priced.slice(0, sectors.length > 4 ? Math.min(ROWS, sectors.length) : 5).map((p) => (
                      <li key={p.ticker} className="flex items-center gap-2 text-[11px] leading-4">
                        <TickerLogo
                          ticker={p.ticker}
                          src={p.profile?.logo_url}
                          className="h-4 w-4"
                          imageClassName="rounded-[4px]"
                          fallbackClassName="rounded-[4px] text-[6px]"
                        />
                        <span className="min-w-0 flex-1 truncate font-medium text-snow-peak" title={p.profile?.name}>{p.ticker}</span>
                        <span className="font-mono tabular-nums text-mist">{share(p.weight)}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

const MAP_SIZE = "relative h-80 sm:h-96 xl:h-auto xl:min-h-[17rem] xl:flex-1";

function Tiles({ positions, mode }: { positions: EnrichedPosition[]; mode: Mode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize({ width, height });
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const rects = useMemo(() => treemap(positions.map((p) => p.market_value), size.width, size.height), [positions, size]);
  return (
    <div ref={ref} className={MAP_SIZE}>
      {/* The list is by size already; its place on the map is only for the eye. */}
      <ul>
        {rects.map((rect, i) => (
          <Tile key={positions[i].ticker} position={positions[i]} rect={rect} mode={mode} />
        ))}
      </ul>
    </div>
  );
}

function Tile({ position, rect, mode }: { position: EnrichedPosition; rect: Rect; mode: Mode }) {
  const { ticker, profile, weight } = position;
  const change = mode === "today" ? position.day_gain_loss_percent : position.gain_loss_percent;
  const { width, height } = rect;
  // What fits: the logo above the text, beside it, the text alone, the ticker, or nothing.
  // The exchange suffix goes first: "WHCA" still says which one it is.
  const name = ticker.length * 7.5 + 6 <= width ? ticker : ticker.split(".")[0];
  const textWidth = Math.max(name.length * 7.5, signed(change).length * 6.1) + 6;
  const stacked = height >= 78 && width >= textWidth;
  const beside = !stacked && height >= 36 && width >= textWidth + 28;
  const hasChange = stacked || beside || (height >= 34 && width >= textWidth);
  const hasTicker = hasChange || (height >= 18 && width >= name.length * 7 + 6);
  const isLarge = stacked && height >= 96 && width >= 84;
  const label = `${profile?.name ?? ticker}: ${signed(change)} ${mode === "today" ? "today" : "unrealized"}, ${share(weight)} of the portfolio`;

  return (
    <li className="absolute p-[1.5px]" style={{ left: rect.x, top: rect.y, width, height }}>
      <Link
        href={`/symbol/${encodeURIComponent(ticker)}`}
        aria-label={label}
        title={label}
        className={cn(
          "flex h-full w-full items-center justify-center overflow-hidden rounded-md text-center",
          stacked ? "flex-col gap-1" : "gap-1.5",
          "transition-[background-color,filter] duration-200 hover:brightness-110",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sunset-orange"
        )}
        style={{ backgroundColor: tileColor(change, mode) }}
      >
        {stacked || beside ? (
          <TickerLogo
            ticker={ticker}
            src={profile?.logo_url}
            className={isLarge ? "h-7 w-7" : "h-5 w-5"}
            imageClassName="rounded-full"
            fallbackClassName="rounded-full text-[8px]"
          />
        ) : null}
        {hasTicker ? (
          <span className="min-w-0">
            <span className={cn("block font-semibold leading-tight text-snow-peak", isLarge ? "text-[13px]" : "text-[11px]")}>{name}</span>
            {hasChange ? (
              <span className={cn("block font-mono leading-tight tabular-nums text-snow-peak/90", isLarge ? "text-xs" : "text-[10px]")}>
                {signed(change)}
              </span>
            ) : null}
          </span>
        ) : null}
      </Link>
    </li>
  );
}

/** The map while it loads: tiles of a plausible portfolio over the two lists. */
function MapSkeleton() {
  return (
    <>
      <div className={MAP_SIZE}>
        <div className="absolute inset-0 grid grid-cols-4 grid-rows-4 gap-[3px]">
          {["col-span-2 row-span-2", "col-span-2", "", "", "row-span-2", "", "col-span-2", "", "col-span-2"].map((span, i) => (
            <Skeleton key={i} className={cn("h-full w-full rounded-md", span)} />
          ))}
        </div>
      </div>
      <div>
        <Skeleton className="h-1.5 w-full rounded-full" />
        <div className="mt-3 grid grid-cols-1 gap-x-4 gap-y-4 sm:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]">
          {["w-32", "w-16"].map((name) => (
            <div key={name} className="space-y-1.5">
              {Array.from({ length: ROWS }).map((_, i) => (
                <div key={i} className="flex h-4 items-center justify-between">
                  <Skeleton shape="line" className={cn("h-2.5", name)} />
                  <Skeleton shape="line" className="h-2.5 w-9" />
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
