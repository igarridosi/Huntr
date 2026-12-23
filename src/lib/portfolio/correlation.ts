/**
 * How a portfolio's positions move together, weighted by the money in each:
 * the one question the portfolio page asks of its holdings.
 *
 *   correlation      Pearson, on daily simple returns over the days two
 *                    positions share.
 *   independent bets The diversification ratio squared,
 *                    (Σ wᵢσᵢ)² / σₚ². N positions that never move together,
 *                    equally weighted and equally volatile, are N bets; N in
 *                    lockstep are one. Weights and volatility count, so a
 *                    portfolio that is mostly one stock is close to one bet.
 *   risk share       Each position's part of the portfolio's variance,
 *                    wᵢ·(Σw)ᵢ / σₚ². The shares add up to 1; a position can
 *                    carry more risk than money, or less, or (a hedge) below 0.
 *   clusters         Average-linkage grouping: two groups join while their
 *                    members correlate CLUSTER_MIN or more on average.
 *
 * Weights are the positions' own, renormalised over the ones with enough
 * history. Volatility is annualised over 252 trading days.
 */

export const CLUSTER_MIN = 0.5;
const TRADING_DAYS = 252;
/** Fewer shared days than this and a pair has no correlation. */
const MIN_DAYS = 5;

export type Closes = Array<{ date: string; close: number }>;

export interface CorrelationPair {
  a: string;
  b: string;
  corr: number;
}

export interface CorrelationCluster {
  /** By weight, largest first. */
  tickers: string[];
  /** Share of the analysed money, 0-1. */
  weight: number;
  /** Average correlation between its members. */
  corr: number;
}

export interface PositionRisk {
  ticker: string;
  /** Share of the analysed money, 0-1. */
  weight: number;
  /** Share of the portfolio's variance; the shares add up to 1. */
  risk: number;
  /** Annualised volatility. */
  volatility: number;
}

export interface CorrelationAnalysis {
  /** Every ticker asked for, clusters first, so the heatmap shows them as blocks. */
  order: string[];
  /** corr[a][b]; NaN where two positions share too few days. */
  corr: Record<string, Record<string, number>>;
  /** Tickers with enough history to be weighed; the rest show in the heatmap only. */
  analysed: string[];
  effectiveBets: number | null;
  /** Average pairwise correlation, each pair weighted by the money in both. */
  weightedCorrelation: number | null;
  clusters: CorrelationCluster[];
  /** In no cluster, by weight. */
  loners: string[];
  risks: PositionRisk[];
  mostCorrelated: CorrelationPair | null;
  bestHedge: CorrelationPair | null;
}

function dailyReturns(series: Closes | undefined): Map<string, number> {
  const sorted = (series ?? []).filter((p) => p.close > 0 && Number.isFinite(p.close)).sort((a, b) => a.date.localeCompare(b.date));
  const out = new Map<string, number>();
  for (let i = 1; i < sorted.length; i++) out.set(sorted[i].date, sorted[i].close / sorted[i - 1].close - 1);
  return out;
}

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function stdev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
}

export function pearson(xs: number[], ys: number[]): number {
  if (xs.length < 2 || xs.length !== ys.length) return NaN;
  const mx = mean(xs);
  const my = mean(ys);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < xs.length; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : NaN;
}

function pairCorrelation(a: Map<string, number>, b: Map<string, number>): number {
  const xs: number[] = [];
  const ys: number[] = [];
  a.forEach((x, date) => {
    const y = b.get(date);
    if (y !== undefined) {
      xs.push(x);
      ys.push(y);
    }
  });
  return xs.length >= MIN_DAYS ? pearson(xs, ys) : NaN;
}

/** Average-linkage clusters of `tickers` at CLUSTER_MIN; singletons included. */
function cluster(tickers: string[], corr: (a: string, b: string) => number): string[][] {
  let groups = tickers.map((t) => [t]);
  const linkage = (g: string[], h: string[]) => {
    let sum = 0;
    for (const a of g) for (const b of h) sum += corr(a, b);
    return sum / (g.length * h.length);
  };
  for (;;) {
    let best: { i: number; j: number; link: number } | null = null;
    for (let i = 0; i < groups.length; i++)
      for (let j = i + 1; j < groups.length; j++) {
        const link = linkage(groups[i], groups[j]);
        if (link >= CLUSTER_MIN && (!best || link > best.link)) best = { i, j, link };
      }
    if (!best) return groups;
    const merged = [...groups[best.i], ...groups[best.j]];
    groups = groups.filter((_, k) => k !== best.i && k !== best.j).concat([merged]);
  }
}

export function analyzeCorrelation(tickers: string[], weights: Record<string, number>, history: Record<string, Closes>): CorrelationAnalysis {
  const returns = new Map(tickers.map((t) => [t, dailyReturns(history[t])]));
  const corr: Record<string, Record<string, number>> = {};
  for (const a of tickers) corr[a] = {};
  for (let i = 0; i < tickers.length; i++) {
    const a = tickers[i];
    corr[a][a] = 1;
    for (let j = i + 1; j < tickers.length; j++) {
      const b = tickers[j];
      corr[a][b] = corr[b][a] = pairCorrelation(returns.get(a)!, returns.get(b)!);
    }
  }

  // Weighed: positions with a volatility, some money and a correlation with every other one weighed.
  const volatility: Record<string, number> = {};
  for (const t of tickers) {
    const r = [...returns.get(t)!.values()];
    if (r.length >= MIN_DAYS) volatility[t] = stdev(r) * Math.sqrt(TRADING_DAYS);
  }
  let analysed = tickers.filter((t) => volatility[t] > 0 && (weights[t] ?? 0) > 0);
  analysed = analysed.filter((a) => analysed.every((b) => a === b || Number.isFinite(corr[a][b])));

  const total = analysed.reduce((s, t) => s + weights[t], 0);
  const w = Object.fromEntries(analysed.map((t) => [t, weights[t] / total]));
  const rho = (a: string, b: string) => corr[a][b];

  // (Σw)ᵢ: each position's covariance with the portfolio.
  const covWithPortfolio = Object.fromEntries(
    analysed.map((a) => [a, analysed.reduce((s, b) => s + w[b] * rho(a, b) * volatility[a] * volatility[b], 0)])
  );
  const variance = analysed.reduce((s, a) => s + w[a] * covWithPortfolio[a], 0);
  const weightedVol = analysed.reduce((s, a) => s + w[a] * volatility[a], 0);

  let pairWeight = 0;
  let pairCorr = 0;
  const pairs: CorrelationPair[] = [];
  for (let i = 0; i < analysed.length; i++)
    for (let j = i + 1; j < analysed.length; j++) {
      const a = analysed[i];
      const b = analysed[j];
      pairWeight += w[a] * w[b];
      pairCorr += w[a] * w[b] * rho(a, b);
      pairs.push({ a, b, corr: rho(a, b) });
    }
  pairs.sort((x, y) => y.corr - x.corr);

  const byWeight = (a: string, b: string) => (w[b] ?? weights[b] ?? 0) - (w[a] ?? weights[a] ?? 0);
  const groups = cluster(analysed, rho).map((g) => g.sort(byWeight));
  const clusters: CorrelationCluster[] = groups
    .filter((g) => g.length > 1)
    .map((g) => {
      let sum = 0;
      let n = 0;
      for (let i = 0; i < g.length; i++)
        for (let j = i + 1; j < g.length; j++) {
          sum += rho(g[i], g[j]);
          n++;
        }
      return { tickers: g, weight: g.reduce((s, t) => s + w[t], 0), corr: sum / n };
    })
    .sort((x, y) => y.weight - x.weight);
  const loners = groups.filter((g) => g.length === 1).map((g) => g[0]).sort(byWeight);
  const unweighed = tickers.filter((t) => !analysed.includes(t)).sort(byWeight);

  return {
    order: [...clusters.flatMap((c) => c.tickers), ...loners, ...unweighed],
    corr,
    analysed,
    effectiveBets: variance > 0 ? weightedVol ** 2 / variance : null,
    weightedCorrelation: pairWeight > 0 ? pairCorr / pairWeight : null,
    clusters,
    loners,
    risks:
      variance > 0
        ? analysed
            .map((t) => ({ ticker: t, weight: w[t], risk: (w[t] * covWithPortfolio[t]) / variance, volatility: volatility[t] }))
            .sort((x, y) => y.risk - x.risk)
        : [],
    mostCorrelated: pairs[0] ?? null,
    bestHedge: pairs.at(-1) ?? null,
  };
}
