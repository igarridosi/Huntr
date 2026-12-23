"use client";

import { FearGreedCard } from "@/components/insights/fear-greed";
import { HuntingGroundCard } from "@/components/insights/hunting-ground";
import { InsightsHeader } from "@/components/insights/insights-header";
import { MarketNews } from "@/components/insights/market-news-row";
import { OpportunityRadar, type RadarSignals } from "@/components/insights/opportunity-radar";
import { useNewsLayout } from "@/components/insights/use-news-layout";

const NO_SIGNALS: RadarSignals = {
  topGainers: [],
  topLosers: [],
  unusualVolume: [],
  buybackLeaders: [],
  breaking52WeekHigh: [],
  valueGrowth: [],
};
const NO_NEWS = new Set<string>();
const NO_WATCHLIST = { lists: [], activeListId: "", alerts: [] };
const NO_SYMBOLS = {};
const noop = () => {};

/**
 * Insights while the page itself is on its way: the page's own cards in their
 * loading state, so nothing moves or changes shape when it lands. It lives in
 * a route group because a loading.tsx in /app would be every section's.
 */
export default function InsightsLoading() {
  const [newsLayout, setNewsLayout] = useNewsLayout();
  return (
    <div className="space-y-6 w-full" suppressHydrationWarning>
      <InsightsHeader />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <HuntingGroundCard
          ground={null}
          loading
          newsTickers={NO_NEWS}
          onWatch={noop}
          isWatched={() => false}
          watchlist={NO_WATCHLIST}
        />
        <FearGreedCard />
      </div>
      <MarketNews
        marketCards={[]}
        stockCards={[]}
        symbols={NO_SYMBOLS}
        marketLoading
        stockLoading
        now={0}
        layout={newsLayout}
        onLayoutChange={setNewsLayout}
      />
      <OpportunityRadar
        signals={NO_SIGNALS}
        performanceWindow="1D"
        onPerformanceWindowChange={noop}
        breakoutMode="near"
        onBreakoutModeChange={noop}
        performanceLoading
        buybackLoading
      />
    </div>
  );
}
