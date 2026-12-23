"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { STALE_TIMES } from "@/lib/constants";
import { useSupabase } from "@/providers/supabase-provider";
import { useAuthGate } from "@/providers/auth-gate-provider";
import { findKnownTickers, withSnapshots } from "@/lib/stock-snapshots";
import { sectorGroups } from "@/lib/portfolio/sectors";
import { applyImport, type ImportedPosition, type ImportMode } from "@/lib/portfolio/apply-import";
import { addLot, costIn, originalOf, quotedLot, withoutOriginal } from "@/lib/portfolio/cost";
import { useCloses } from "@/hooks/use-closes";
import type { BrokerHistory } from "@/lib/portfolio/broker-history";
import { mergeHistory } from "@/lib/portfolio/merge-history";
import { converter, fxSymbols } from "@/lib/portfolio/prices";
import type {
  DisplayCurrency,
  OpeningPosition,
  PortfolioStore,
  Portfolio,
  PortfolioPosition,
  PortfolioTransaction,
  EnrichedPosition,
  PortfolioSummary,
  PortfolioImportResult,
} from "@/types/portfolio";
import type { SupabaseClient } from "@supabase/supabase-js";

// ---- Legacy migration key ----

const LEGACY_STORAGE_KEY = "huntr_portfolio_v1";

// ---- Default Store ----

function createDefaultStore(): PortfolioStore {
  return {
    portfolios: [
      {
        id: "default",
        name: "My Portfolio",
        positions: [],
        transaction_history: [],
        created_at: new Date().toISOString(),
        realized_gain_loss: 0,
      },
    ],
    activePortfolioId: "default",
  };
}

function normalizePortfolio(portfolio: Portfolio): Portfolio {
  return {
    ...portfolio,
    transaction_history: Array.isArray(portfolio.transaction_history)
      ? portfolio.transaction_history
      : [],
    realized_gain_loss: Number.isFinite(portfolio.realized_gain_loss)
      ? portfolio.realized_gain_loss
      : 0,
    cash: Number.isFinite(portfolio.cash) && (portfolio.cash ?? 0) >= 0 ? portfolio.cash : 0,
    show_cash: portfolio.show_cash === true,
    ...(portfolio.currency !== undefined ? { currency: portfolio.currency === "EUR" ? "EUR" : "USD" } : {}),
  };
}

function normalizeStore(store: PortfolioStore): PortfolioStore {
  const normalizedPortfolios = Array.isArray(store.portfolios)
    ? store.portfolios.map(normalizePortfolio)
    : createDefaultStore().portfolios;

  return {
    ...store,
    portfolios: normalizedPortfolios,
    activePortfolioId:
      normalizedPortfolios.find((p) => p.id === store.activePortfolioId)?.id ??
      normalizedPortfolios[0]?.id ??
      "default",
  };
}

function getLegacyLocalStore(): PortfolioStore | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PortfolioStore;
    return normalizeStore(parsed);
  } catch {
    return null;
  }
}

async function persistPortfolioStore(
  supabase: SupabaseClient,
  userId: string,
  store: PortfolioStore
): Promise<void> {
  const payload = normalizeStore(store);
  const { error } = await supabase
    .from("user_portfolio_state")
    .upsert({ user_id: userId, data: payload }, { onConflict: "user_id" });

  if (error) {
    console.error("[Portfolio] Failed to persist store:", error.message);
  }
}

async function fetchPortfolioStore(
  supabase: SupabaseClient,
  userId: string
): Promise<PortfolioStore> {
  const { data, error } = await supabase
    .from("user_portfolio_state")
    .select("data")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    console.error("[Portfolio] Failed to fetch store:", error.message);
    return getLegacyLocalStore() ?? createDefaultStore();
  }

  if (data?.data) {
    return normalizeStore(data.data as PortfolioStore);
  }

  const legacy = getLegacyLocalStore();
  const initial = legacy ?? createDefaultStore();
  await persistPortfolioStore(supabase, userId, initial);
  return normalizeStore(initial);
}

// ---- Unique ID ----

function uid(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

// ---- CSV helpers ----

function parseCSVLine(line: string): string[] {
  const cols: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (ch === '"') {
      // Escaped quote inside quoted field
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (ch === "," && !inQuotes) {
      cols.push(current.trim());
      current = "";
      continue;
    }

    current += ch;
  }

  cols.push(current.trim());
  return cols;
}

function parseCSVRows(csv: string): string[][] {
  return csv
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map(parseCSVLine);
}

function normalizeDividendYield(raw: number | null | undefined): number {
  if (!Number.isFinite(raw) || raw === null || raw === undefined || raw <= 0) {
    return 0;
  }
  // Some providers return 0.034 (3.4%), others return 3.4
  return raw > 1 ? raw / 100 : raw;
}

// The same empty lists every time, so that nothing is worked out again for them.
const NO_TRANSACTIONS: PortfolioTransaction[] = [];
const NO_OPENING: OpeningPosition[] = [];

// ---- Query Keys ----

const PORTFOLIO_KEY = ["portfolio", "v1"] as const;
const PORTFOLIO_ENRICHED_KEY = ["portfolio", "enriched"] as const;

// ---- Enrichment helpers ----

function enrichPositions(
  positions: PortfolioPosition[],
  profiles: (import("@/types/stock").StockProfile | null)[],
  quotes: (import("@/types/stock").StockQuote | null)[],
  /** From the currency a company is quoted in to the page's. Null without a rate. */
  toDisplay: (amount: number, currency: string) => number | null = (amount) => amount,
  display: DisplayCurrency = "USD"
): EnrichedPosition[] {
  // Total market value for weight calculation
  let totalMarketValue = 0;
  const raw = positions.map((pos, i) => {
    const quote = quotes[i];
    const profile = profiles[i];
    const price = quote?.price ?? 0;
    const rate = toDisplay(1, quote?.currency || "USD");
    const market_value = price * pos.shares * (rate ?? 0);
    // What was paid in the page's own currency is not converted at all.
    const paid = costIn(pos, display);
    const cost_basis = rate === null ? 0 : paid !== null ? paid * pos.shares : pos.avg_cost * pos.shares * rate;
    const gain_loss = market_value - cost_basis;
    const gain_loss_percent = cost_basis > 0 ? gain_loss / cost_basis : 0;
    const dayChangePercent = quote?.day_change_percent ?? 0;
    const previousValue = market_value / (1 + dayChangePercent);
    const day_gain_loss = market_value - previousValue;
    const day_gain_loss_percent = dayChangePercent;

    totalMarketValue += market_value;

    return {
      ...pos,
      profile,
      quote,
      market_value,
      cost_basis,
      gain_loss,
      gain_loss_percent,
      weight: 0, // computed below
      day_gain_loss,
      day_gain_loss_percent,
      ...(rate === null ? { no_rate: true as const } : {}),
    };
  });

  // Calculate weights
  return raw.map((p) => ({
    ...p,
    weight: totalMarketValue > 0 ? p.market_value / totalMarketValue : 0,
  }));
}

function computeSummary(positions: EnrichedPosition[]): PortfolioSummary {
  const total_market_value = positions.reduce((s, p) => s + p.market_value, 0);
  const total_cost_basis = positions.reduce((s, p) => s + p.cost_basis, 0);
  const unrealized_gain_loss = total_market_value - total_cost_basis;
  const unrealized_gain_loss_percent =
    total_cost_basis > 0 ? unrealized_gain_loss / total_cost_basis : 0;

  const total_day_gain_loss = positions.reduce((s, p) => s + p.day_gain_loss, 0);
  const previousTotalValue = total_market_value - total_day_gain_loss;
  const total_day_gain_loss_percent =
    previousTotalValue > 0 ? total_day_gain_loss / previousTotalValue : 0;

  // Sector allocation
  const sector_allocation = Object.fromEntries(sectorGroups(positions).map((g) => [g.sector, g.weight]));

  // Weighted metrics
  let weighted_pe = 0;
  let weighted_dividend_yield = 0;
  let weighted_beta = 0;
  let peWeightSum = 0;

  for (const p of positions) {
    if (!p.quote) continue;
    if (p.quote.pe_ratio > 0 && p.quote.pe_ratio < 500) {
      weighted_pe += p.quote.pe_ratio * p.weight;
      peWeightSum += p.weight;
    }
    weighted_dividend_yield += normalizeDividendYield(p.quote.dividend_yield ?? 0) * p.weight;
    weighted_beta += (p.quote.beta ?? 1) * p.weight;
  }
  if (peWeightSum > 0) weighted_pe /= peWeightSum;

  return {
    total_market_value,
    total_cost_basis,
    unrealized_gain_loss,
    unrealized_gain_loss_percent,
    total_day_gain_loss,
    total_day_gain_loss_percent,
    position_count: positions.length,
    sector_allocation,
    top_holding_weight: positions.length > 0 ? Math.max(...positions.map((p) => p.weight)) : 0,
    weighted_pe: peWeightSum > 0 ? weighted_pe * peWeightSum : 0,
    weighted_dividend_yield,
    weighted_beta,
    realized_gain_loss: 0,
  };
}

// ---- The Hook ----

export function usePortfolio() {
  const { supabase, user, isLoading: isAuthLoading } = useSupabase();
  const { openGate } = useAuthGate();
  const queryClient = useQueryClient();
  const portfolioQueryKey = [...PORTFOLIO_KEY, user?.id ?? "anon"] as const;

  // ── Store query ──

  const storeQuery = useQuery<PortfolioStore>({
    queryKey: portfolioQueryKey,
    queryFn: async () => {
      if (!user) return createDefaultStore();
      return fetchPortfolioStore(supabase, user.id);
    },
    staleTime: Infinity,
    enabled: !isAuthLoading,
  });

  const store = storeQuery.data ?? createDefaultStore();
  const activePortfolioId = store.activePortfolioId;
  const portfolios = store.portfolios;
  const activePortfolio =
    portfolios.find((p) => p.id === activePortfolioId) ?? portfolios[0];

  // ── Update store helper ──

  const updateStore = useCallback(
    (updater: (s: PortfolioStore) => PortfolioStore) => {
      if (!user) {
        openGate("portfolio");
        return;
      }

      queryClient.setQueryData<PortfolioStore>(portfolioQueryKey, (previous) => {
        const current = normalizeStore(previous ?? createDefaultStore());
        const updated = normalizeStore(updater(current));
        void persistPortfolioStore(supabase, user.id, updated);
        return updated;
      });
    },
    [openGate, portfolioQueryKey, queryClient, supabase, user]
  );

  // ── Set active portfolio ──

  const setActivePortfolio = useCallback(
    (id: string) => {
      updateStore((s) => ({ ...s, activePortfolioId: id }));
    },
    [updateStore]
  );

  // ── Portfolio CRUD ──

  const createPortfolio = useCallback(
    (name: string) => {
      const id = uid();
      updateStore((s) => ({
        ...s,
        portfolios: [
          ...s.portfolios,
          {
            id,
            name,
            positions: [],
            transaction_history: [],
            created_at: new Date().toISOString(),
            realized_gain_loss: 0,
          },
        ],
        activePortfolioId: id,
      }));
      return id;
    },
    [updateStore]
  );

  const renamePortfolio = useCallback(
    (id: string, name: string) => {
      updateStore((s) => ({
        ...s,
        portfolios: s.portfolios.map((p) =>
          p.id === id ? { ...p, name } : p
        ),
      }));
    },
    [updateStore]
  );

  const deletePortfolio = useCallback(
    (id: string) => {
      if (id === "default") return;
      updateStore((s) => ({
        ...s,
        portfolios: s.portfolios.filter((p) => p.id !== id),
        activePortfolioId: s.activePortfolioId === id ? "default" : s.activePortfolioId,
      }));
    },
    [updateStore]
  );

  /** Cash beside the positions: an amount, and whether the page shows it. */
  const setCash = useCallback(
    (patch: { cash?: number; show_cash?: boolean }) => {
      const cash =
        patch.cash === undefined ? undefined : Number.isFinite(patch.cash) ? Math.max(0, patch.cash) : 0;
      updateStore((s) => ({
        ...s,
        portfolios: s.portfolios.map((p) =>
          p.id === s.activePortfolioId
            ? {
                ...p,
                // Typed in the currency the page is showing.
                ...(cash !== undefined ? { cash, cash_currency: p.currency ?? "USD" } : {}),
                ...(patch.show_cash !== undefined ? { show_cash: patch.show_cash } : {}),
              }
            : p
        ),
      }));
    },
    [updateStore]
  );

  const setCurrency = useCallback(
    (currency: DisplayCurrency) => {
      updateStore((s) => ({
        ...s,
        portfolios: s.portfolios.map((p) => (p.id === s.activePortfolioId ? { ...p, currency } : p)),
      }));
    },
    [updateStore]
  );

  // ── Position CRUD ──

  /** What a held company is quoted in, if its price has been read. Prices typed by hand are in it. */
  const quoteCurrencyOf = useCallback(
    (ticker: string) =>
      queryClient
        .getQueriesData<EnrichedPosition[]>({ queryKey: PORTFOLIO_ENRICHED_KEY })
        .flatMap(([, held]) => held ?? [])
        .find((p) => p.ticker === ticker)?.quote?.currency,
    [queryClient]
  );

  const addPosition = useCallback(
    (ticker: string, shares: number, avg_cost: number, added_at?: string, portfolioId?: string) => {
      const targetId = portfolioId ?? activePortfolioId;
      const upper = ticker.toUpperCase();
      const normalizedAddedAt = (() => {
        if (!added_at) return new Date().toISOString();
        const parsed = new Date(added_at);
        return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
      })();
      updateStore((s) => ({
        ...s,
        portfolios: s.portfolios.map((p) => {
          if (p.id !== targetId) return p;
          const existing = p.positions.find((pos) => pos.ticker === upper);
          const transaction: PortfolioTransaction = {
            id: uid(),
            ticker: upper,
            side: "buy",
            shares,
            price: avg_cost,
            executed_at: normalizedAddedAt,
            realized_gain_loss: 0,
          };
          if (existing) {
            // Average up/down: recalculate avg_cost
            const lot = quotedLot(shares, avg_cost, quoteCurrencyOf(upper));
            return {
              ...p,
              transaction_history: [...p.transaction_history, transaction],
              positions: p.positions.map((pos) =>
                pos.ticker === upper ? addLot(pos, lot) : pos
              ),
            };
          }
          return {
            ...p,
            transaction_history: [...p.transaction_history, transaction],
            positions: [
              ...p.positions,
              {
                ticker: upper,
                shares,
                avg_cost,
                added_at: normalizedAddedAt,
                notes: "",
              },
            ],
          };
        }),
      }));
    },
    [activePortfolioId, quoteCurrencyOf, updateStore]
  );

  const updatePosition = useCallback(
    (ticker: string, updates: Partial<Pick<PortfolioPosition, "shares" | "avg_cost" | "notes" | "added_at">>) => {
      const upper = ticker.toUpperCase();
      updateStore((s) => ({
        ...s,
        portfolios: s.portfolios.map((p) => {
          if (p.id !== activePortfolioId) return p;
          return {
            ...p,
            positions: p.positions.map((pos) =>
              pos.ticker !== upper
                ? pos
                : // A new average, typed in the quote currency, leaves the one paid behind.
                  updates.avg_cost !== undefined && updates.avg_cost !== pos.avg_cost
                  ? { ...withoutOriginal(pos), ...updates }
                  : { ...pos, ...updates }
            ),
          };
        }),
      }));
    },
    [activePortfolioId, updateStore]
  );

  const removePosition = useCallback(
    (ticker: string) => {
      const upper = ticker.toUpperCase();
      updateStore((s) => ({
        ...s,
        portfolios: s.portfolios.map((p) => {
          if (p.id !== activePortfolioId) return p;
          return {
            ...p,
            positions: p.positions.filter((pos) => pos.ticker !== upper),
          };
        }),
      }));
    },
    [activePortfolioId, updateStore]
  );

  const applyTransaction = useCallback(
    (
      ticker: string,
      side: "buy" | "sell",
      shares: number,
      price: number,
      transactionDate?: string,
      portfolioId?: string
    ) => {
      if (!Number.isFinite(shares) || shares <= 0 || !Number.isFinite(price) || price <= 0) {
        return;
      }

      const targetId = portfolioId ?? activePortfolioId;
      const upper = ticker.toUpperCase();
      const normalizedTransactionDate = (() => {
        if (!transactionDate) return new Date().toISOString();
        const parsed = new Date(transactionDate);
        return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
      })();

      updateStore((s) => ({
        ...s,
        portfolios: s.portfolios.map((p) => {
          if (p.id !== targetId) return p;

          const existing = p.positions.find((pos) => pos.ticker === upper);
          const currentRealized = p.realized_gain_loss ?? 0;

          if (side === "buy") {
            const transaction: PortfolioTransaction = {
              id: uid(),
              ticker: upper,
              side: "buy",
              shares,
              price,
              executed_at: normalizedTransactionDate,
              realized_gain_loss: 0,
            };

            if (existing) {
              const lot = quotedLot(shares, price, quoteCurrencyOf(upper));
              return {
                ...p,
                transaction_history: [...p.transaction_history, transaction],
                positions: p.positions.map((pos) =>
                  pos.ticker === upper ? addLot(pos, lot) : pos
                ),
              };
            }

            return {
              ...p,
              transaction_history: [...p.transaction_history, transaction],
              positions: [
                ...p.positions,
                {
                  ticker: upper,
                  shares,
                  avg_cost: price,
                  added_at: normalizedTransactionDate,
                  notes: "",
                },
              ],
            };
          }

          // Sell
          if (!existing || existing.shares <= 0) return p;

          const sellShares = Math.min(shares, existing.shares);
          const costBasisPerShare = existing.avg_cost;
          const realized = (price - costBasisPerShare) * sellShares;
          const totalCostBefore = existing.shares * costBasisPerShare;
          const totalCostAfter = totalCostBefore - sellShares * costBasisPerShare;
          const nextShares = existing.shares - sellShares;
          const nextAvgCost = nextShares > 0 ? totalCostAfter / nextShares : existing.avg_cost;

          const transaction: PortfolioTransaction = {
            id: uid(),
            ticker: upper,
            side: "sell",
            shares: sellShares,
            price,
            executed_at: normalizedTransactionDate,
            realized_gain_loss: realized,
          };

          return {
            ...p,
            realized_gain_loss: currentRealized + realized,
            transaction_history: [...p.transaction_history, transaction],
            positions:
              nextShares <= 1e-9
                ? p.positions.filter((pos) => pos.ticker !== upper)
                : p.positions.map((pos) =>
                    pos.ticker === upper ? { ...pos, shares: nextShares, avg_cost: nextAvgCost } : pos
                  ),
          };
        }),
      }));
    },
    [activePortfolioId, quoteCurrencyOf, updateStore]
  );

  const hasPosition = useCallback(
    (ticker: string): boolean => {
      const upper = ticker.toUpperCase();
      return activePortfolio?.positions.some((pos) => pos.ticker === upper) ?? false;
    },
    [activePortfolio]
  );

  // ── Data Enrichment ──

  const activeTickers = useMemo(
    () => activePortfolio?.positions.map((p) => p.ticker) ?? [],
    [activePortfolio]
  );

  const enrichedQuery = useQuery<EnrichedPosition[]>({
    queryKey: [
      ...PORTFOLIO_ENRICHED_KEY,
      activePortfolioId,
      activeTickers.join(","),
    ],
    queryFn: async () => {
      if (!activePortfolio || activePortfolio.positions.length === 0) return [];

      const results = await withSnapshots(activePortfolio.positions, queryClient);

      return enrichPositions(
        activePortfolio.positions,
        results.map((r) => r.profile),
        results.map((r) => r.quote)
      );
    },
    staleTime: STALE_TIMES.WATCHLIST,
    enabled: activeTickers.length > 0,
    placeholderData: (previousData) => previousData,
  });

  // ── Exchange rates ──

  const currency: DisplayCurrency = activePortfolio?.currency ?? "USD";
  // What the broker says each sale made, at the rate of its own day.
  const realizedSales = useMemo(
    () => (activePortfolio?.transaction_history ?? []).filter((tx) => tx.external_id && tx.side === "sell" && tx.realized_gain_loss !== 0),
    [activePortfolio]
  );
  const today = new Date().toISOString().slice(0, 10);
  const recently = new Date(Date.parse(today) - 14 * 86_400_000).toISOString().slice(0, 10);
  const ratesFrom = realizedSales.reduce((from, tx) => (tx.executed_at < from ? tx.executed_at.slice(0, 10) : from), recently);
  const cashCurrency = activePortfolio?.cash_currency ?? "USD";
  const ratesQuery = useCloses(
    fxSymbols(
      [
        ...(enrichedQuery.data ?? []).map((p) => p.quote?.currency || "USD"),
        ...realizedSales.map((tx) => tx.realized_currency),
        // The scalar kept from operations entered by hand has always been read as dollars.
        "USD",
        cashCurrency,
      ],
      currency
    ),
    ratesFrom
  );
  const convert = useMemo(() => converter(currency, ratesQuery.data ?? {}), [currency, ratesQuery.data]);

  // Merge enriched data with latest store metadata
  const positions = useMemo<EnrichedPosition[]>(() => {
    const enriched = enrichedQuery.data ?? [];
    if (!activePortfolio) return enriched;

    const storeByTicker = new Map(
      activePortfolio.positions.map((p) => [p.ticker, p] as const)
    );

    // Keep only positions that still exist in the store, and work their value
    // out again: the prices are fetched per company, so buying more of one
    // already held does not fetch anything.
    const current = enriched.filter((e) => storeByTicker.has(e.ticker));
    return enrichPositions(
      current.map((e) => storeByTicker.get(e.ticker)!),
      current.map((e) => e.profile),
      current.map((e) => e.quote),
      (amount, from) => convert(amount, from, today),
      currency
    );
  }, [enrichedQuery.data, activePortfolio, convert, currency, today]);

  // ── Summary ──

  const summary = useMemo(() => {
    const base = computeSummary(positions);
    const realized = realizedSales.reduce(
      (sum, tx) => sum + (convert(tx.realized_gain_loss, tx.realized_currency ?? "USD", tx.executed_at.slice(0, 10)) ?? 0),
      convert(activePortfolio?.realized_gain_loss ?? 0, "USD", today) ?? 0
    );
    return { ...base, realized_gain_loss: realized };
  }, [activePortfolio?.realized_gain_loss, convert, positions, realizedSales, today]);

  // ── Import / Export ──

  const exportToCSV = useCallback((): string => {
    if (!activePortfolio) return "";
    const headers = ["Ticker", "Shares", "Avg Cost", "Added At", "Notes"];
    const rows = activePortfolio.positions.map((pos) => [
      pos.ticker,
      pos.shares.toString(),
      pos.avg_cost.toString(),
      pos.added_at,
      `"${pos.notes.replace(/"/g, '""')}"`,
    ]);
    return [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
  }, [activePortfolio]);

  /** Pasted positions, checked and converted already. One write for all of them. */
  const importPositions = useCallback(
    (imported: ImportedPosition[], mode: ImportMode) => {
      const now = new Date().toISOString();
      updateStore((s) => ({
        ...s,
        portfolios: s.portfolios.map((p) => (p.id === activePortfolioId ? applyImport(p, imported, mode, now) : p)),
      }));
    },
    [activePortfolioId, updateStore]
  );

  /** A broker's history, already previewed. One write; the positions stay as they are. */
  const importHistory = useCallback(
    (history: BrokerHistory, tickers: Record<string, string | null>) => {
      updateStore((s) => ({
        ...s,
        portfolios: s.portfolios.map((p) => (p.id === activePortfolioId ? mergeHistory(p, history, tickers).portfolio : p)),
      }));
    },
    [activePortfolioId, updateStore]
  );

  /** Huntr's own export. */
  const importFromCSV = useCallback(
    async (csv: string): Promise<PortfolioImportResult> => {
      const rows = parseCSVRows(csv);
      if (rows.length < 2) {
        return {
          success: false,
          mode: "unknown-format",
          importedCount: 0,
          skippedInvalidRows: 0,
          skippedUnknownTickers: [],
          replacedPortfolio: false,
        };
      }

      const headers = rows[0].map((h) => h.toLowerCase());

      // Companies already held stay whatever the market data says about them
      // (delisted, renamed): only a sale in the file takes one out.
      const held = new Set(activePortfolio?.positions.map((p) => p.ticker) ?? []);

      const validateKnownTickers = async (
        tickers: string[]
      ): Promise<{ known: Set<string>; unknown: string[] }> => {
        const unique = Array.from(new Set(tickers.map((t) => t.trim().toUpperCase()).filter(Boolean)));
        // Throws if any company could not be looked up: the import stops
        // there, before anything has changed.
        const found = await findKnownTickers(unique);
        const known = new Set(unique.filter((ticker) => found.has(ticker) || held.has(ticker)));
        return { known, unknown: unique.filter((ticker) => !known.has(ticker)) };
      };

      // Format A (legacy app CSV): Ticker,Shares,Avg Cost,Added At,Notes
      const tickerIdx = headers.indexOf("ticker");
      const sharesIdx = headers.indexOf("shares");
      const avgCostIdx = headers.indexOf("avg cost");

      if (tickerIdx >= 0 && sharesIdx >= 0 && avgCostIdx >= 0) {
        const parsed: Array<{ ticker: string; shares: number; avg_cost: number }> = [];
        let skippedInvalidRows = 0;

        for (const cols of rows.slice(1)) {
          const ticker = cols[tickerIdx]?.trim().toUpperCase();
          const shares = parseFloat(cols[sharesIdx] ?? "0");
          const avg_cost = parseFloat(cols[avgCostIdx] ?? "0");
          if (ticker && shares > 0 && avg_cost > 0) {
            parsed.push({ ticker, shares, avg_cost });
          } else {
            skippedInvalidRows += 1;
          }
        }

        const { known, unknown } = await validateKnownTickers(parsed.map((p) => p.ticker));
        const validRows = parsed.filter((p) => known.has(p.ticker));

        updateStore((s) => ({
          ...s,
          portfolios: s.portfolios.map((p) => {
            if (p.id !== activePortfolioId) return p;

            const merged = new Map(
              p.positions.map((pos) => [
                pos.ticker,
                { shares: pos.shares, totalCost: pos.shares * pos.avg_cost, notes: pos.notes, original: originalOf(pos) },
              ])
            );

            for (const row of validRows) {
              const current = merged.get(row.ticker) ?? { shares: 0, totalCost: 0, notes: "", original: {} };
              const totalShares = current.shares + row.shares;
              const totalCost = current.totalCost + row.shares * row.avg_cost;
              merged.set(row.ticker, {
                shares: totalShares,
                totalCost,
                notes: current.notes,
                // The file does not say what currency was paid.
                original: {},
              });
            }

            const positions: PortfolioPosition[] = Array.from(merged.entries())
              .map(([ticker, value]) => ({
                ticker,
                shares: value.shares,
                avg_cost: value.shares > 0 ? value.totalCost / value.shares : 0,
                ...value.original,
                added_at: new Date().toISOString(),
                notes: value.notes,
              }))
              .filter((pos) => pos.shares > 0 && (pos.avg_cost > 0 || held.has(pos.ticker)));

            return { ...p, positions };
          }),
        }));

        return {
          success: validRows.length > 0,
          mode: "legacy",
          importedCount: validRows.length,
          skippedInvalidRows,
          skippedUnknownTickers: unknown,
          replacedPortfolio: false,
        };
      }

      return {
        success: false,
        mode: "unknown-format",
        importedCount: 0,
        skippedInvalidRows: 0,
        skippedUnknownTickers: [],
        replacedPortfolio: false,
      };
    },
    // `activePortfolio` is read inside (realised P&L and positions), so it
    // has to be a dependency - without it an import could merge against a
    // stale snapshot of the portfolio.
    [activePortfolio, activePortfolioId, updateStore]
  );

  return {
    // Enriched positions
    positions,
    summary,
    isLoading:
      isAuthLoading ||
      storeQuery.isLoading ||
      (enrichedQuery.isLoading && positions.length === 0 && activeTickers.length > 0) ||
      ratesQuery.isLoading,
    isError: enrichedQuery.isError,

    // Portfolio management
    portfolios,
    activePortfolioId,
    activePortfolio,
    setActivePortfolio,
    createPortfolio,
    renamePortfolio,
    deletePortfolio,
    currency,
    setCurrency,
    /** Companies the totals leave out, for want of an exchange rate. */
    noRate: ratesQuery.isLoading ? [] : positions.filter((p) => p.no_rate).map((p) => p.ticker),
    cash: convert(activePortfolio?.cash ?? 0, cashCurrency, today) ?? 0,
    showCash: activePortfolio?.show_cash === true,
    setCash,

    // Position CRUD
    addPosition,
    updatePosition,
    removePosition,
    applyTransaction,
    transactionHistory: activePortfolio?.transaction_history ?? NO_TRANSACTIONS,
    opening: activePortfolio?.opening_positions ?? NO_OPENING,
    hasPosition,

    // Import/Export
    exportToCSV,
    importFromCSV,
    importPositions,
    importHistory,
  };
}
