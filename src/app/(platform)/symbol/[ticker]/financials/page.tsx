"use client";

import { useState } from "react";
import { useParams } from "next/navigation";
import { useFinancials } from "@/hooks/use-stock-data";
import { PeriodToggle } from "@/components/financials/period-toggle";
import {
  FinancialTable,
  type FinancialRowDef,
} from "@/components/financials/financial-table";
import { MetricChart } from "@/components/financials/metric-chart";
import { DataHuntingLoader } from "@/components/stock/data-hunting-loader";
import { sourceNotes } from "@/lib/financials/figure-source";
import { cn } from "@/lib/utils";
import type { PeriodType, FinancialPeriod } from "@/types/financials";

const ANNUAL_VISIBLE_YEARS = 10;
const QUARTERLY_VISIBLE_PERIODS = 40;

function sortByDateAsc<T extends FinancialPeriod>(rows: T[]): T[] {
  return rows
    .slice()
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
}

function sortByDateDesc<T extends FinancialPeriod>(rows: T[]): T[] {
  return rows
    .slice()
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
}

function limitVisiblePeriods<T extends FinancialPeriod>(
  rows: T[],
  periodType: PeriodType
): T[] {
  const limit = periodType === "annual" ? ANNUAL_VISIBLE_YEARS : QUARTERLY_VISIBLE_PERIODS;
  return rows.slice(0, limit);
}

// ---- Statement Section Toggle ----

type StatementType = "income" | "balance" | "cashflow";

const statementTabs: { key: StatementType; label: string }[] = [
  { key: "income", label: "Income Statement" },
  { key: "balance", label: "Balance Sheet" },
  { key: "cashflow", label: "Cash Flow" },
];

// ---- Row Definitions ----

const incomeRows: FinancialRowDef[] = [
  { label: "Revenue", key: "revenue", bold: true },
  { label: "Cost of Revenue", key: "cost_of_revenue", indent: true },
  { label: "Gross Profit", key: "gross_profit", bold: true },
  { label: "Operating Expenses", key: "operating_expenses", indent: true },
  { label: "Operating Income", key: "operating_income", bold: true },
  { label: "Interest Expense", key: "interest_expense", indent: true },
  { label: "Pre-Tax Income", key: "pre_tax_income" },
  { label: "Income Tax", key: "income_tax", indent: true },
  { label: "Net Income", key: "net_income", bold: true },
  { label: "EBITDA", key: "ebitda" },
  { label: "EPS (Basic)", key: "eps_basic", format: "eps" },
  { label: "EPS (Diluted)", key: "eps_diluted", format: "eps" },
  { label: "Shares Out. (Diluted)", key: "shares_outstanding_diluted" },
];

const balanceRows: FinancialRowDef[] = [
  { label: "Cash & Equivalents", key: "cash_and_equivalents" },
  { label: "Short-Term Investments", key: "short_term_investments", indent: true },
  { label: "Total Current Assets", key: "total_current_assets", bold: true },
  { label: "Total Non-Current Assets", key: "total_non_current_assets" },
  { label: "Total Assets", key: "total_assets", bold: true },
  { label: "Total Current Liabilities", key: "total_current_liabilities" },
  { label: "Long-Term Debt", key: "long_term_debt" },
  { label: "Total Non-Current Liabilities", key: "total_non_current_liabilities" },
  { label: "Total Liabilities", key: "total_liabilities", bold: true },
  { label: "Total Equity", key: "total_equity", bold: true },
  { label: "Retained Earnings", key: "retained_earnings", indent: true },
  { label: "Shares Outstanding", key: "shares_outstanding" },
];

const cashFlowRows: FinancialRowDef[] = [
  { label: "Operating Cash Flow", key: "operating_cash_flow", bold: true },
  { label: "Capital Expenditures", key: "capital_expenditures", indent: true },
  { label: "Free Cash Flow", key: "free_cash_flow", bold: true },
  { label: "Dividends Paid", key: "dividends_paid", indent: true },
  { label: "Share Repurchases", key: "share_repurchases", indent: true },
  { label: "Net Investing", key: "net_investing" },
  { label: "Net Financing", key: "net_financing" },
  { label: "Net Change in Cash", key: "net_change_in_cash", bold: true },
];

// ---- Page ----

export default function FinancialsPage() {
  const params = useParams<{ ticker: string }>();
  const ticker = (params.ticker ?? "").toUpperCase();

  const [periodType, setPeriodType] = useState<PeriodType>("annual");
  const [activeStatement, setActiveStatement] = useState<StatementType>("income");

  const { data: financials, isLoading } = useFinancials(ticker, periodType);

  if (isLoading) {
    return <DataHuntingLoader ticker={ticker} compact />;
  }

  if (!financials) {
    return (
      <p className="text-sm text-mist py-8 text-center">
        No financial data found for {ticker}.
      </p>
    );
  }

  // Select data based on active statement
  const getData = (): FinancialPeriod[] => {
    switch (activeStatement) {
      case "income":
        return limitVisiblePeriods(
          sortByDateDesc(financials.income_statement[periodType]),
          periodType
        );
      case "balance":
        return limitVisiblePeriods(
          sortByDateDesc(financials.balance_sheet[periodType]),
          periodType
        );
      case "cashflow":
        return limitVisiblePeriods(
          sortByDateDesc(financials.cash_flow[periodType]),
          periodType
        );
    }
  };

  const getRows = (): FinancialRowDef[] => {
    switch (activeStatement) {
      case "income":
        return incomeRows;
      case "balance":
        return balanceRows;
      case "cashflow":
        return cashFlowRows;
    }
  };

  const notes = sourceNotes(getData());

  // Chart data (annual chronological for trends)
  const annualIncome = sortByDateAsc(financials.income_statement.annual).slice(-ANNUAL_VISIBLE_YEARS);
  const annualCashFlow = sortByDateAsc(financials.cash_flow.annual).slice(-ANNUAL_VISIBLE_YEARS);

  const revenueData = annualIncome.map((is) => ({
    period: is.period.replace("FY", ""),
    value: is.revenue,
  }));

  const netIncomeData = annualIncome.map((is) => ({
    period: is.period.replace("FY", ""),
    value: is.net_income,
  }));

  const fcfData = annualCashFlow.map((cf) => ({
    period: cf.period.replace("FY", ""),
    value: cf.free_cash_flow,
  }));

  return (
    <div className="space-y-6">
      {/* Controls: Statement tabs + Period toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        {/* Statement tabs */}
        <div className="inline-flex items-center gap-0.5 self-start rounded-xl bg-wolf-black/40 p-1 ring-1 ring-inset ring-wolf-border/40">
          {statementTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveStatement(tab.key)}
              aria-pressed={activeStatement === tab.key}
              className={cn(
                "min-h-9 cursor-pointer whitespace-nowrap rounded-lg px-3.5 text-[12px] font-medium",
                "transition-[color,background-color,transform] duration-150 ease-out active:scale-[0.96]",
                "motion-reduce:transition-none motion-reduce:active:scale-100 sm:min-h-7",
                activeStatement === tab.key
                  ? "bg-sunset-orange/12 text-sunset-orange"
                  : "text-mist hover:text-snow-peak"
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <PeriodToggle value={periodType} onChange={setPeriodType} />
      </div>

      {/* Financial Table */}
      <div className="insight-enter rounded-xl bg-wolf-surface px-6 py-4 ring-1 ring-inset ring-wolf-border/50">
        <FinancialTable data={getData()} rows={getRows()} />
        {notes.length > 0 && (
          <ul className="mt-3 space-y-1 text-[11px] text-mist/70">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
      </div>

      {/* Metric Trend Charts (annual only) */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <MetricChart
          title="Revenue"
          data={revenueData}
          dataKey="value"
          type="bar"
        />
        <MetricChart
          title="Net Income"
          data={netIncomeData}
          dataKey="value"
          type="area"
          color="#FFBF69"
        />
        <MetricChart
          title="Free Cash Flow"
          data={fcfData}
          dataKey="value"
          type="area"
        />
      </div>
    </div>
  );
}
