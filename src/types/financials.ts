/**
 * Financial statement types — Domain Model.
 * Source of Truth: ARCHITECTURE.md § 2.2
 */

export type PeriodType = "annual" | "quarterly";

export interface FinancialPeriod {
  period: string;   // 'FY2024' | 'Q3 2024'
  date: string;     // '2024-09-28' (fiscal year end)
  currency: string; // 'USD'
  /** Which vendor mapped the row; what its capex field means depends on it (see lib/dcf/free-cash-flow.ts). */
  source?: "yahoo" | "alphavantage";
}

/**
 * Where a figure the vendor did not send came from.
 *  - computed:  an identity over lines it did send (EBITDA = EBIT + depreciation)
 *  - filing:    the company's own SEC filing
 *  - derived:   filed figures subtracted (fourth quarter = year less nine months)
 *  - operating: operating revenue standing in for total revenue
 *  - estimate:  an approximation; never to be shown as a reported figure
 */
export type FigureSource = "computed" | "filing" | "derived" | "operating" | "estimate";

/** The income lines a vendor can leave out. */
export type FillableLine = "revenue" | "ebitda" | "eps_basic" | "eps_diluted" | "shares_outstanding_basic" | "shares_outstanding_diluted";

export interface IncomeStatement extends FinancialPeriod {
  revenue: number;
  cost_of_revenue: number;
  gross_profit: number;
  operating_expenses: number;
  operating_income: number;
  interest_expense: number;
  /** Interest earned on cash and securities. Optional: older cached rows and some vendors do not carry it. */
  interest_income?: number;
  pre_tax_income: number;
  income_tax: number;
  net_income: number;
  // Null when no source has the figure. Not 0: a company that earned nothing
  // and a figure that never arrived are different answers.
  eps_basic: number | null;
  eps_diluted: number | null;
  shares_outstanding_basic: number | null;
  shares_outstanding_diluted: number | null;
  ebitda: number | null;
  /** Lines the vendor did not send, and how each was obtained. Absent: as reported. */
  sources?: Partial<Record<FillableLine, FigureSource>>;
}

export interface BalanceSheet extends FinancialPeriod {
  cash_and_equivalents: number;
  short_term_investments: number;
  total_current_assets: number;
  total_non_current_assets: number;
  total_assets: number;
  total_current_liabilities: number;
  long_term_debt: number;
  total_non_current_liabilities: number;
  total_liabilities: number;
  total_equity: number;
  retained_earnings: number;
  shares_outstanding: number;
}

export interface CashFlowStatement extends FinancialPeriod {
  operating_cash_flow: number;
  capital_expenditures: number;
  free_cash_flow: number;
  dividends_paid: number;
  share_repurchases: number;
  net_investing: number;
  net_financing: number;
  net_change_in_cash: number;
}

export interface CompanyFinancials {
  ticker: string;
  income_statement: {
    annual: IncomeStatement[];
    quarterly: IncomeStatement[];
  };
  balance_sheet: {
    annual: BalanceSheet[];
    quarterly: BalanceSheet[];
  };
  cash_flow: {
    annual: CashFlowStatement[];
    quarterly: CashFlowStatement[];
  };
}
