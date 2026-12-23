"use client";

import { createContext, useCallback, useContext } from "react";
import { formatCurrency } from "@/lib/utils";
import type { DisplayCurrency } from "@/types/portfolio";

/** The currency the portfolio page shows its totals in. */
export const MoneyCurrency = createContext<DisplayCurrency>("USD");

/** Formats an amount that is already in the page's currency. */
export function useMoney() {
  const currency = useContext(MoneyCurrency);
  return useCallback(
    (value: number, options?: { compact?: boolean; decimals?: number }) => formatCurrency(value, { ...options, currency }),
    [currency]
  );
}
