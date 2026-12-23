/**
 * The rows of the import preview: what the user pasted, what they changed, and
 * whether each one can be saved as it stands.
 */

import { rateTo, type CompanyMatch, type Rates } from "@/lib/portfolio/import-lookup";
import type { ImportedPosition } from "@/lib/portfolio/apply-import";
import { amountText, isTicker, normalizeTicker, parseAmount, type ParsedPaste } from "@/lib/portfolio/parse-positions";

export interface DraftRow {
  id: number;
  lines: number[];
  ticker: string;
  shares: string;
  price: string;
  /** Why the line could not be read. Goes away once the user edits it. */
  problem?: string;
}

export type RowStatus =
  | "new"
  | "updated"
  | "not-found"
  | "error"
  /** The symbol has been typed but not looked up yet. */
  | "unchecked"
  /** The company, its currency or the exchange rate could not be read. */
  | "unavailable";

export interface PreviewRow {
  draft: DraftRow;
  status: RowStatus;
  message?: string;
  name?: string;
  quoteCurrency?: string;
  /** The price in the company's quote currency. */
  converted?: number;
  /** Present only when the row can be saved. */
  position?: ImportedPosition;
}

/** The pasted lines in the order they were written, read or not. */
export function draftRows({ positions, errors }: ParsedPaste): DraftRow[] {
  return [
    ...positions.map((p) => ({
      id: p.lines[0],
      lines: p.lines,
      ticker: p.ticker,
      shares: amountText(p.shares),
      price: amountText(p.price),
    })),
    ...errors.map((e) => ({
      id: e.line,
      lines: [e.line],
      ticker: e.ticker,
      shares: e.shares,
      price: e.price,
      problem: e.reason,
    })),
  ].sort((a, b) => a.id - b.id);
}

export function previewRow(
  draft: DraftRow,
  context: { currency: string; companies: Record<string, CompanyMatch>; rates: Rates; held: ReadonlySet<string> }
): PreviewRow {
  const ticker = normalizeTicker(draft.ticker);
  const company = context.companies[ticker];
  const found = company?.status === "found" ? company : null;
  const price = parseAmount(draft.price);
  const shares = parseAmount(draft.shares);
  const rate = found?.currency ? rateTo(context.currency, found.currency, context.rates) : null;
  const converted = price !== null && rate !== null ? price * rate : undefined;

  const row = (status: RowStatus, message?: string): PreviewRow => ({
    draft,
    status,
    message,
    name: found?.name,
    quoteCurrency: found?.currency ?? undefined,
    converted,
  });

  if (draft.problem) return row("error", draft.problem);
  if (!isTicker(ticker)) return row("error", ticker ? "That is not a valid symbol." : "Type the symbol.");
  if (company?.status === "missing") {
    return row("not-found", "No company with this symbol. European listings need their exchange, like ASML.AS or VOD.L.");
  }
  if (shares === null) return row("error", "The shares must be a number above 0, with a dot for decimals.");
  if (price === null) return row("error", "The price must be a number above 0, with a dot for decimals.");
  if (!company) return row("unchecked");
  if (!found) return row("unavailable", "This company could not be looked up right now.");
  if (!found.currency) return row("unavailable", "Its trading currency is not known, so the price cannot be converted.");
  if (converted === undefined || !Number.isFinite(converted) || converted <= 0) {
    return row("unavailable", `No exchange rate from ${context.currency} to ${found.currency} right now.`);
  }
  return {
    ...row(context.held.has(found.ticker) ? "updated" : "new"),
    position: { ticker: found.ticker, shares, avg_cost: converted, original_cost: price, original_currency: context.currency },
  };
}
