/**
 * Portfolio domain types — Position tracking with cost basis.
 */

export interface PortfolioPosition {
  ticker: string;
  shares: number;
  /** Average cost per share, in the currency the company is quoted in. */
  avg_cost: number;
  /** The same as the user wrote it, in the currency they paid in. Absent in older positions. */
  original_cost?: number;
  original_currency?: string;
  added_at: string;         // ISO date
  notes: string;
}

export interface PortfolioTransaction {
  id: string;
  ticker: string;
  side: "buy" | "sell";
  shares: number;
  price: number;
  executed_at: string; // ISO date
  realized_gain_loss: number;
  // From a broker's history; absent in operations entered by hand.
  /** The broker's own id: the same operation is never saved twice. */
  external_id?: string;
  isin?: string;
  name?: string;
  /** Of `price`. Without it, the currency the company is quoted in. */
  price_currency?: string;
  /** What was really paid or received, fees included. */
  total?: number;
  total_currency?: string;
  /** Of `realized_gain_loss`. */
  realized_currency?: string;
}

/** Shares already held when the recorded history begins. Not a purchase: it has no price. */
export interface OpeningPosition {
  ticker: string;
  shares: number;
  date: string; // YYYY-MM-DD
}

/** A split the earlier operations have already been adjusted for. */
export interface AppliedSplit {
  id: string;
  isin: string;
  /** New shares per old share. */
  ratio: number;
  executed_at: string;
}

export type DisplayCurrency = "USD" | "EUR";

export interface Portfolio {
  id: string;
  name: string;
  positions: PortfolioPosition[];
  transaction_history: PortfolioTransaction[];
  created_at: string;       // ISO date
  realized_gain_loss: number;
  /** Uninvested cash the user keeps beside the positions. */
  cash?: number;
  /** USD when absent. */
  cash_currency?: DisplayCurrency;
  /** What the totals are shown in. USD when absent. */
  currency?: DisplayCurrency;
  opening_positions?: OpeningPosition[];
  applied_splits?: AppliedSplit[];
  /** The ticker chosen for each ISIN, for the next import. */
  isin_tickers?: Record<string, string>;
  /** Whether the page shows the cash. Off until the user turns it on. */
  show_cash?: boolean;
}

export interface PortfolioStore {
  portfolios: Portfolio[];
  activePortfolioId: string;
}

/** Enriched position — merged with live quote + profile data. Amounts are in the page's currency. */
export interface EnrichedPosition extends PortfolioPosition {
  profile: import("./stock").StockProfile | null;
  quote: import("./stock").StockQuote | null;
  // Computed P&L
  market_value: number;
  cost_basis: number;
  gain_loss: number;
  gain_loss_percent: number;
  // Allocation weight (0-1)
  weight: number;
  // Daily P&L
  day_gain_loss: number;
  day_gain_loss_percent: number;
  /** There was no exchange rate, so its amounts are 0 and it must be reported. */
  no_rate?: true;
}

/** Portfolio-level aggregate metrics */
export interface PortfolioSummary {
  total_market_value: number;
  total_cost_basis: number;
  total_day_gain_loss: number;
  total_day_gain_loss_percent: number;
  position_count: number;
  // Diversification
  sector_allocation: Record<string, number>;  // sector -> weight
  top_holding_weight: number;
  // Weighted metrics
  /** Null when no company held has one. */
  weighted_pe: number | null;
  /** Share of the money in companies the P/E counts, 0-1. */
  pe_coverage: number;
  weighted_dividend_yield: number;
  /** Null when no position held has one. */
  weighted_beta: number | null;
  /** Share of the money in positions with a beta, 0-1. */
  beta_coverage: number;
  realized_gain_loss: number;
  unrealized_gain_loss: number;
  /** On the cost of what is held now. There is none for the realised gain, nor for both together. */
  unrealized_gain_loss_percent: number;
}

export interface PortfolioImportResult {
  success: boolean;
  mode: "legacy" | "unknown-format";
  importedCount: number;
  skippedInvalidRows: number;
  skippedUnknownTickers: string[];
  replacedPortfolio: boolean;
}
