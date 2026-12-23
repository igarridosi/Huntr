"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, Trash2 } from "lucide-react";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Spinner } from "@/components/ui/spinner";
import type { ImportNotice } from "@/components/portfolio/import-csv";
import { applyImport, removedByReplace, type ImportedPosition, type ImportMode } from "@/lib/portfolio/apply-import";
import { fetchRates, lookUpCompanies, rateCurrency, rateTo, type CompanyMatch, type Rates } from "@/lib/portfolio/import-lookup";
import { draftRows, previewRow, type DraftRow, type PreviewRow, type RowStatus } from "@/lib/portfolio/import-preview";
import { isTicker, normalizeTicker, parsePositions, PASTE_CURRENCIES, type PasteCurrency } from "@/lib/portfolio/parse-positions";
import { cn } from "@/lib/utils";
import type { PortfolioPosition } from "@/types/portfolio";

export interface PasteForm {
  text: string;
  currency: PasteCurrency;
  mode: ImportMode;
}
export const EMPTY_PASTE: PasteForm = { text: "", currency: "USD", mode: "add" };

const CURRENCIES = PASTE_CURRENCIES.map((code) => ({ key: code, label: code }));
const MODES = [
  { key: "add" as const, label: "Add to existing" },
  { key: "replace" as const, label: "Replace positions" },
];
const EXAMPLE = "NVDA, 2.5, 123.69\nASML.AS, 1, 612.40\nBRK.B, 3, 401.15";

const STATUS: Record<RowStatus, { label: string; variant: BadgeProps["variant"] }> = {
  new: { label: "New", variant: "default" },
  updated: { label: "Updated", variant: "outline" },
  "not-found": { label: "Not found", variant: "golden" },
  error: { label: "Error", variant: "golden" },
  unchecked: { label: "Not checked", variant: "secondary" },
  unavailable: { label: "No data", variant: "golden" },
};

const COLUMNS = "sm:grid-cols-[6.5rem_minmax(0,1fr)_5.5rem_6.5rem_7.5rem_5.5rem_2rem]";

/** On phones the feedback button floats over the bottom right corner, dialogs included. */
const FOOTER = "flex items-center gap-3 border-t border-wolf-border/40 py-3.5 pl-5 pr-14 sm:pr-5";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const money = (value: number, digits = 2) =>
  value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: value < 1 ? 6 : digits });
const count = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 6 });

function Notice({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-lg bg-golden-hour/10 px-3 py-2.5 text-xs leading-relaxed text-snow-peak ring-1 ring-inset ring-golden-hour/25"
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-golden-hour" aria-hidden />
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  );
}

/**
 * Pasting positions, in two steps: the text, then every row as it would be
 * saved. Nothing reaches the portfolio before the last button.
 */
export function ImportPaste({
  form,
  onFormChange,
  positions,
  onImport,
}: {
  form: PasteForm;
  onFormChange: (form: PasteForm) => void;
  positions: readonly PortfolioPosition[];
  onImport: (imported: ImportedPosition[], mode: ImportMode, notice: ImportNotice) => void;
}) {
  const [drafts, setDrafts] = useState<DraftRow[] | null>(null);
  const [companies, setCompanies] = useState<Record<string, CompanyMatch>>({});
  const [rates, setRates] = useState<Rates>({});
  const [pending, setPending] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);

  /** Looks up companies and the rates they need. False if the market data could not be read. */
  const check = async (tickers: string[]): Promise<boolean> => {
    const valid = [...new Set(tickers.map(normalizeTicker))].filter(isTicker);
    setPending((n) => n + 1);
    setFailure(null);
    try {
      const found = await lookUpCompanies(valid);
      const quoted = Object.values(found).flatMap((c) => (c.status === "found" && c.currency ? [c.currency] : []));
      const fresh = await fetchRates(form.currency, quoted);
      setRates((before) => ({ ...before, ...fresh }));
      setCompanies((before) => ({ ...before, ...found }));
      return true;
    } catch {
      setFailure("Market data is unavailable right now. Nothing has been saved, and your text is still here.");
      return false;
    } finally {
      setPending((n) => n - 1);
    }
  };

  const preview = async () => {
    const rows = draftRows(parsePositions(form.text));
    if (rows.length === 0) {
      setFailure("There are no positions to read. Paste one per line: symbol, shares, average price.");
      return;
    }
    if (await check(rows.map((r) => r.ticker))) setDrafts(rows);
  };

  if (!drafts) {
    return <PasteStep form={form} onFormChange={onFormChange} busy={pending > 0} failure={failure} onPreview={preview} />;
  }
  return (
    <PreviewStep
      drafts={drafts}
      onDraftsChange={setDrafts}
      form={form}
      companies={companies}
      rates={rates}
      positions={positions}
      busy={pending > 0}
      failure={failure}
      onCheck={check}
      onBack={() => {
        setDrafts(null);
        setFailure(null);
      }}
      onImport={onImport}
    />
  );
}

// ---- Step 1: the text ----

function PasteStep({
  form,
  onFormChange,
  busy,
  failure,
  onPreview,
}: {
  form: PasteForm;
  onFormChange: (form: PasteForm) => void;
  busy: boolean;
  failure: string | null;
  onPreview: () => void;
}) {
  const id = useId();
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) onPreview();
      }}
    >
      <div className="scroll-quiet min-h-0 flex-1 space-y-5 overflow-y-auto py-5 pl-5 pr-3">
        <div>
          <label htmlFor={`${id}-text`} className="mb-1.5 block text-xs font-medium text-snow-peak">
            Your positions, one per line: symbol, shares, average price
          </label>
          <textarea
            id={`${id}-text`}
            autoFocus
            rows={8}
            readOnly={busy}
            spellCheck={false}
            autoCapitalize="characters"
            autoComplete="off"
            value={form.text}
            onChange={(e) => onFormChange({ ...form, text: e.target.value })}
            placeholder={EXAMPLE}
            aria-describedby={`${id}-help`}
            // 16px on phones: anything smaller and iOS zooms the page in.
            className="block w-full resize-y rounded-lg border border-wolf-border bg-wolf-black/40 px-3 py-2.5 font-mono text-base leading-relaxed text-snow-peak placeholder:text-mist/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sunset-orange/60 sm:text-[13px]"
          />
          <p id={`${id}-help`} className="mt-1.5 text-[11px] leading-relaxed text-mist">
            You can copy three columns straight from Excel. To write decimals with a comma, separate the values with
            semicolons. European companies need their exchange: ASML.AS, VOD.L, SAP.DE.
          </p>
        </div>

        <div className="flex flex-col gap-4 sm:flex-row sm:gap-8">
          <div>
            <p className="mb-1.5 text-xs font-medium text-snow-peak">Currency of the average price</p>
            <SegmentedTabs
              items={CURRENCIES}
              value={form.currency}
              onChange={(currency) => onFormChange({ ...form, currency })}
              ariaLabel="Currency of the average price"
              size="sm"
              disabled={busy}
            />
          </div>
          <div>
            <p className="mb-1.5 text-xs font-medium text-snow-peak">What to do with them</p>
            <SegmentedTabs
              items={MODES}
              value={form.mode}
              onChange={(mode) => onFormChange({ ...form, mode })}
              ariaLabel="What to do with them"
              size="sm"
              disabled={busy}
            />
            <p className="mt-1.5 text-[11px] text-mist">
              {form.mode === "add"
                ? "Shares are added to the ones you hold."
                : "Positions that are not in the text are removed."}
            </p>
          </div>
        </div>

        {failure ? <Notice>{failure}</Notice> : null}
      </div>

      <div className={cn(FOOTER, "justify-end")}>
        <Button type="submit" disabled={!form.text.trim()} aria-disabled={busy}>
          {busy ? <Spinner size="sm" color="white" /> : null}
          {busy ? "Looking up companies…" : "Preview"}
        </Button>
      </div>
    </form>
  );
}

// ---- Step 2: every row as it would be saved ----

function PreviewStep({
  drafts,
  onDraftsChange,
  form,
  companies,
  rates,
  positions,
  busy,
  failure,
  onCheck,
  onBack,
  onImport,
}: {
  drafts: DraftRow[];
  onDraftsChange: (drafts: DraftRow[]) => void;
  form: PasteForm;
  companies: Record<string, CompanyMatch>;
  rates: Rates;
  positions: readonly PortfolioPosition[];
  busy: boolean;
  failure: string | null;
  onCheck: (tickers: string[]) => Promise<boolean>;
  onBack: () => void;
  onImport: (imported: ImportedPosition[], mode: ImportMode, notice: ImportNotice) => void;
}) {
  const { currency, mode, text } = form;
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);

  const held = useMemo(() => new Map(positions.map((p) => [p.ticker, p])), [positions]);
  const rows = useMemo(() => {
    const context = { currency, companies, rates, held: new Set(held.keys()) };
    return drafts.map((draft) => previewRow(draft, context));
  }, [drafts, currency, companies, rates, held]);

  const ready = rows.flatMap((r) => (r.position ? [r.position] : []));
  const tickers = new Set(ready.map((p) => p.ticker));
  const unresolved = rows.length - ready.length;
  // A row still to be corrected is not a position to remove.
  const mentioned = [...tickers, ...rows.map((r) => normalizeTicker(r.draft.ticker))];
  const removed = mode === "replace" ? removedByReplace([...held.keys()], mentioned) : [];
  const canImport = ready.length > 0 && unresolved === 0 && !busy;

  // What each company would end up at, from the very function that saves.
  const after = useMemo(() => {
    const portfolio = { id: "", name: "", positions: [...positions], transaction_history: [], created_at: "", realized_gain_loss: 0 };
    const imported = rows.flatMap((r) => (r.position ? [r.position] : []));
    return new Map(applyImport(portfolio, imported, mode, "").positions.map((p) => [p.ticker, p]));
  }, [positions, rows, mode]);

  const update = (id: number, patch: Partial<DraftRow>) =>
    onDraftsChange(drafts.map((d) => (d.id === id ? { ...d, ...patch, problem: undefined } : d)));

  const checkTyped = (ticker: string) => {
    if (isTicker(normalizeTicker(ticker)) && !companies[normalizeTicker(ticker)]) void onCheck([ticker]);
  };

  const remove = (id: number) => {
    onDraftsChange(drafts.filter((d) => d.id !== id));
    headingRef.current?.focus();
  };

  // A price marked in one currency and read as another would be saved wrong.
  const otherCurrencies = useMemo(
    () => [...new Set(parsePositions(text).positions.flatMap((p) => (p.currency && p.currency !== currency ? [p.currency] : [])))],
    [text, currency]
  );

  const quoted = [...new Set(rows.flatMap((r) => (r.position && r.quoteCurrency !== currency ? [r.quoteCurrency!] : [])))];
  const exchanged = quoted.some((q) => rateCurrency(q)?.code !== currency);

  // The portfolio page adds every value up as dollars, whatever it is quoted in.
  const notDollars = [
    ...new Set(rows.flatMap((r) => (r.position && r.quoteCurrency !== "USD" ? [`${r.position.ticker} (${r.quoteCurrency})`] : []))),
  ];

  const importAll = () => {
    if (!canImport) return;
    const added = [...tickers].filter((t) => !held.has(t)).length;
    const parts = [
      added ? `${added} new` : "",
      tickers.size - added ? `${tickers.size - added} updated` : "",
      removed.length ? `${removed.length} removed` : "",
    ].filter(Boolean);
    onImport(ready, mode, { title: `${plural(tickers.size, "position")} imported`, message: `${parts.join(", ")}.`, variant: "success" });
  };

  return (
    <>
      <div className="scroll-quiet min-h-0 flex-1 space-y-4 overflow-y-auto py-5 pl-5 pr-3">
        <div>
          <h3 ref={headingRef} tabIndex={-1} className="text-sm font-semibold text-snow-peak outline-none">
            {mode === "add" ? "Adding to your portfolio" : "Replacing your positions"}
          </h3>
          <p className="mt-0.5 text-xs text-mist" aria-live="polite">
            {busy
              ? "Looking up companies…"
              : unresolved > 0
                ? `${plural(unresolved, "row")} to correct or remove before importing.`
                : ready.length > 0
                  ? "Check that each company is the one you hold."
                  : "No rows left. Go back to paste your positions."}
          </p>
        </div>

        {failure ? (
          <Notice
            action={
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void onCheck(drafts.map((d) => d.ticker))}>
                Try again
              </Button>
            }
          >
            {failure}
          </Notice>
        ) : rows.some((r) => r.status === "unavailable") ? (
          <Notice
            action={
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void onCheck(drafts.map((d) => d.ticker))}>
                Try again
              </Button>
            }
          >
            Some data could not be read. Those rows cannot be saved until it can.
          </Notice>
        ) : null}

        {otherCurrencies.length > 0 ? (
          <Notice>
            Some prices are marked in {otherCurrencies.join(" and ")}, but they are being read as {currency}. Go back to change
            the currency if that is not right.
          </Notice>
        ) : null}

        {quoted.length > 0 ? (
          <div className="rounded-lg bg-snow-peak/[0.04] px-3 py-2.5 text-xs leading-relaxed text-mist ring-1 ring-inset ring-wolf-border/40">
            <p className="font-mono text-snow-peak">
              {quoted.map((q) => `1 ${currency} = ${money(rateTo(currency, q, rates) ?? 0, 4)} ${q}`).join("  ·  ")}
            </p>
            {exchanged ? (
              <p className="mt-0.5">
                This is the current rate, not the one from the day you bought. The converted cost, and the gain it gives, are an
                approximation.
              </p>
            ) : null}
            {quoted.some((q) => rateCurrency(q)?.units === 100) ? (
              <p className="mt-0.5">London prices are quoted in pence (GBp): paste them in pounds.</p>
            ) : null}
          </div>
        ) : null}

        {notDollars.length > 0 ? (
          <Notice>
            Portfolio totals do not convert currencies yet. {notDollars.join(", ")} will be counted as if quoted in dollars, so
            the total value and the weights will be off.
          </Notice>
        ) : null}

        {rows.length > 0 ? (
          <div>
            <div
              className={cn("hidden gap-x-3 pb-2 text-[10px] font-medium uppercase tracking-[0.09em] text-mist sm:grid", COLUMNS)}
              aria-hidden
            >
              <span>Symbol</span>
              <span>Company</span>
              <span>Shares</span>
              <span>Price ({currency})</span>
              <span className="text-right">Converted</span>
              <span>Status</span>
            </div>
            <ul className="divide-y divide-wolf-border/40 border-y border-wolf-border/40">
              {rows.map((row) => (
                <Row
                  key={row.draft.id}
                  row={row}
                  currency={currency}
                  note={rowNote(row, rows, mode, held, after)}
                  onChange={(patch) => update(row.draft.id, patch)}
                  onTickerDone={() => checkTyped(row.draft.ticker)}
                  onRemove={() => remove(row.draft.id)}
                />
              ))}
            </ul>
          </div>
        ) : null}

        {removed.length > 0 && ready.length > 0 ? (
          <div className="rounded-lg bg-bearish/10 px-3 py-2.5 text-xs leading-relaxed text-snow-peak ring-1 ring-inset ring-bearish/25">
            <p className="font-medium">
              {plural(removed.length, "position")} will be removed from your portfolio, along with {removed.length === 1 ? "its" : "their"} notes:
            </p>
            <p className="mt-0.5 font-mono">{removed.join(", ")}</p>
          </div>
        ) : null}
      </div>

      <div className={cn(FOOTER, "justify-between")}>
        <Button type="button" variant="ghost" onClick={onBack}>
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back
        </Button>
        <Button type="button" onClick={importAll} disabled={!canImport}>
          Import {plural(canImport ? tickers.size : rows.length, "position")}
        </Button>
      </div>
    </>
  );
}

/** The line under a row: what is wrong with it, or what saving it does. */
function rowNote(
  row: PreviewRow,
  rows: PreviewRow[],
  mode: ImportMode,
  held: ReadonlyMap<string, PortfolioPosition>,
  after: ReadonlyMap<string, PortfolioPosition>
): string | undefined {
  if (row.message) return row.message;
  const notes: string[] = [];
  if (row.draft.lines.length > 1) {
    notes.push(`Lines ${row.draft.lines.join(", ")} added up at their average price.`);
  }
  const ticker = row.position?.ticker;
  if (ticker) {
    if (ticker !== normalizeTicker(row.draft.ticker)) notes.push(`Saved as ${ticker}.`);
    if (rows.some((other) => other !== row && other.position?.ticker === ticker)) {
      notes.push(`Repeated: all its rows are added up as one ${ticker} position.`);
    }
    const before = held.get(ticker);
    const next = after.get(ticker);
    if (before && next) {
      notes.push(
        `${mode === "add" ? "You hold" : "Now"} ${count(before.shares)} at ${money(before.avg_cost)}. ` +
          `It becomes ${count(next.shares)} at ${money(next.avg_cost)} ${row.quoteCurrency}.`
      );
    }
  }
  return notes.join(" ") || undefined;
}

function Row({
  row,
  currency,
  note,
  onChange,
  onTickerDone,
  onRemove,
}: {
  row: PreviewRow;
  currency: string;
  note?: string;
  onChange: (patch: Partial<DraftRow>) => void;
  onTickerDone: () => void;
  onRemove: () => void;
}) {
  const { draft } = row;
  const id = useId();
  const what = draft.ticker || `line ${draft.lines[0]}`;
  const status = STATUS[row.status];
  const field = (key: "ticker" | "shares" | "price", label: string) => (
    <div>
      <label htmlFor={`${id}-${key}`} className="mb-1 block text-[11px] text-mist sm:sr-only">
        {label}
        <span className="sr-only"> for {what}</span>
      </label>
      <Input
        id={`${id}-${key}`}
        value={draft[key]}
        inputMode={key === "ticker" ? "text" : "decimal"}
        autoComplete="off"
        spellCheck={false}
        aria-describedby={note ? `${id}-note` : undefined}
        onChange={(e) => onChange({ [key]: key === "ticker" ? e.target.value.toUpperCase() : e.target.value })}
        onBlur={key === "ticker" ? onTickerDone : undefined}
        onKeyDown={(e) => {
          if (e.key === "Enter" && key === "ticker") onTickerDone();
        }}
        className="h-10 px-2.5 font-mono text-base focus-visible:ring-offset-0 sm:h-9 sm:text-xs"
      />
    </div>
  );

  return (
    <li className="py-3">
      <div className={cn("grid grid-cols-2 items-center gap-x-3 gap-y-2.5", COLUMNS)}>
        <div className="order-1 col-span-2 flex min-w-0 items-center gap-3 sm:order-2 sm:col-span-1">
          <p className={cn("min-w-0 flex-1 truncate text-sm sm:text-xs", row.name ? "font-medium text-snow-peak" : "text-mist")} title={row.name}>
            {row.name ?? `Line ${draft.lines.join(", ")}`}
          </p>
          <Badge variant={status.variant} className="shrink-0 whitespace-nowrap sm:hidden">
            {status.label}
          </Badge>
        </div>
        <div className="order-2 sm:order-1">{field("ticker", "Symbol")}</div>
        <div className="order-3">{field("shares", "Shares")}</div>
        <div className="order-4">{field("price", `Price (${currency})`)}</div>
        <div className="order-5 font-mono text-xs tabular-nums text-snow-peak sm:text-right">
          <span className="mb-1 block font-sans text-[11px] text-mist sm:hidden">Converted</span>
          <span className="flex h-10 items-center sm:block sm:h-auto">
            {row.converted !== undefined ? `${money(row.converted)} ${row.quoteCurrency}` : "—"}
          </span>
        </div>
        <div className="order-6 hidden sm:block">
          <Badge variant={status.variant} className="whitespace-nowrap">
            {status.label}
          </Badge>
        </div>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${what}`}
          className="order-7 col-span-2 flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-xs text-mist transition-colors hover:text-snow-peak focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sunset-orange/60 sm:col-span-1 sm:w-8"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
          <span className="sm:hidden">Remove</span>
        </button>
      </div>
      {note ? (
        <p id={`${id}-note`} className={cn("mt-2 text-[11px] leading-relaxed", row.message ? "text-golden-hour" : "text-mist")}>
          {note}
        </p>
      ) : null}
    </li>
  );
}
