"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/portfolio/notice";
import type { BrokerHistory } from "@/lib/portfolio/broker-history";
import { brokerCompanies, TICKER_RE, type BrokerCompany } from "@/lib/portfolio/identify";
import { lookUpCompanies } from "@/lib/portfolio/import-lookup";
import { mergeHistory } from "@/lib/portfolio/merge-history";
import { cn } from "@/lib/utils";
import type { Portfolio } from "@/types/portfolio";

/** The ticker of each ISIN: null still to be chosen, the ISIN itself for "not listed". */
export type ChosenTickers = Record<string, string | null>;

const COLUMNS = "sm:grid-cols-[minmax(0,1fr)_9rem_6rem_8rem]";
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const shares = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 6 });
const formatDay = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** A broker's history as it would be saved. Nothing reaches the portfolio before the last button. */
export function ImportHistory({
  portfolio,
  history,
  tickers,
  onTickersChange,
  onBack,
  onImport,
}: {
  portfolio: Portfolio;
  history: BrokerHistory;
  tickers: ChosenTickers;
  onTickersChange: (tickers: ChosenTickers) => void;
  onBack: () => void;
  onImport: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);

  // The very function that saves, so what is shown is what will be there.
  const merged = useMemo(() => mergeHistory(portfolio, history, tickers), [portfolio, history, tickers]);
  const companies = useMemo(() => brokerCompanies(history.trades), [history]);
  const operations = useMemo(() => {
    const count = new Map<string, number>();
    for (const t of history.trades) count.set(t.isin, (count.get(t.isin) ?? 0) + 1);
    return count;
  }, [history]);

  const opening = new Map(merged.opening.map((o) => [o.ticker, o.shares]));
  const held = new Set(portfolio.positions.map((p) => p.ticker));
  // The order is set once: a row must not jump away while it is being corrected.
  const [order] = useState(() => {
    const rank = (c: BrokerCompany) => (tickers[c.isin] ? (held.has(tickers[c.isin]!) ? 1 : 2) : 0);
    return [...companies].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  });

  const undecided = companies.filter((c) => !tickers[c.isin]).length;
  const traded = new Set(companies.map((c) => tickers[c.isin]));
  const untouched = merged.opening.filter((o) => held.has(o.ticker) && !traded.has(o.ticker));
  const blocked = undecided > 0 || merged.impossible.length > 0 || history.problems.length > 0;

  return (
    <>
      <div className="scroll-quiet min-h-0 flex-1 space-y-4 overflow-y-auto py-5 pl-5 pr-3">
        <div>
          <h3 ref={headingRef} tabIndex={-1} className="text-sm font-semibold text-snow-peak outline-none">
            {plural(history.trades.length, "operation")} in {plural(companies.length, "company", "companies")}
          </h3>
          <p className="mt-0.5 text-xs text-mist" aria-live="polite">
            {undecided > 0
              ? `${plural(undecided, "company", "companies")} without a ticker. Choose one, or mark it as not listed.`
              : "Check that each ticker is the company you traded."}
          </p>
        </div>

        {history.problems.length > 0 ? (
          <Notice>
            Some rows could not be read, and leaving them out would make your return wrong:{" "}
            {history.problems.slice(0, 4).join(" ")}
            {history.problems.length > 4 ? ` And ${history.problems.length - 4} more.` : ""}
          </Notice>
        ) : null}
        {undecided === 0 && merged.impossible.length > 0 ? (
          <Notice>
            Your portfolio holds fewer shares than these files leave you with:{" "}
            {merged.impossible.map((i) => `${i.ticker} (${shares(-i.shares)} missing)`).join(", ")}. Check the ticker, or update
            your positions and import again.
          </Notice>
        ) : null}
        {merged.changed.length > 0 ? (
          <Notice>
            The opening shares of {merged.changed.join(", ")} are not the ones from your last import. Make sure your positions are
            up to date before going on.
          </Notice>
        ) : null}

        <ul className="space-y-1 rounded-lg bg-snow-peak/[0.04] px-3 py-2.5 text-xs leading-relaxed text-mist ring-1 ring-inset ring-wolf-border/40">
          <li>
            {formatDay(history.from)} to {formatDay(history.to)}: {plural(merged.added, "new operation")}
            {merged.known > 0 ? `, ${merged.known.toLocaleString("en-US")} already saved` : ""}
            {history.repeated > 0 ? `, ${plural(history.repeated, "repeated row")} skipped` : ""}.
          </li>
          {merged.opening.length > 0 ? (
            <li>
              Opening positions: {plural(merged.opening.length, "company", "companies")} you already held on{" "}
              {formatDay(merged.opening[0].date)}, at that day&rsquo;s market price.
              {untouched.length > 0 ? ` ${untouched.map((o) => o.ticker).join(", ")} had no operations since.` : ""}
            </li>
          ) : null}
          {history.splits.map((s) => (
            <li key={s.id}>
              {s.name} split {Number(s.ratio.toFixed(4))}:1 on {formatDay(s.executedAt.slice(0, 10))}: earlier shares are adjusted.
            </li>
          ))}
          {merged.replaced > 0 ? (
            <li>{plural(merged.replaced, "operation")} you had entered by hand {merged.replaced === 1 ? "is" : "are"} in the files, and will count once.</li>
          ) : null}
          {merged.kept > 0 ? (
            <li>{plural(merged.kept, "operation")} entered by hand {merged.kept === 1 ? "is" : "are"} not in the files, and will stay.</li>
          ) : null}
          {history.deposits + history.withdrawals > 0 ? (
            <li>
              {plural(history.deposits, "deposit")} and {plural(history.withdrawals, "withdrawal")} read. They are not saved: your
              return is worked out from what each operation moved.
            </li>
          ) : null}
          <li>Your return will not include dividends{history.hasDividends ? "" : ": these files do not have them"}.</li>
          <li>Your shares and average costs do not change.</li>
        </ul>

        <div>
          <div className={cn("hidden gap-x-3 pb-2 text-[10px] font-medium uppercase tracking-[0.09em] text-mist sm:grid", COLUMNS)}>
            <span>Company</span>
            <span>Ticker</span>
            <span className="text-right">Operations</span>
            <span className="text-right">Opening shares</span>
          </div>
          <ul className="divide-y divide-wolf-border/40 border-y border-wolf-border/40">
            {order.map((company) => (
              <CompanyRow
                key={company.isin}
                company={company}
                ticker={tickers[company.isin]}
                operations={operations.get(company.isin) ?? 0}
                opening={opening.get(tickers[company.isin] ?? "") ?? 0}
                isHeld={held.has(tickers[company.isin] ?? "")}
                onChange={(ticker) => onTickersChange({ ...tickers, [company.isin]: ticker })}
              />
            ))}
          </ul>
        </div>
      </div>

      {/* On phones the feedback button floats over the bottom right corner. */}
      <div className="flex items-center justify-between gap-3 border-t border-wolf-border/40 py-3.5 pl-5 pr-14 sm:pr-5">
        <Button type="button" variant="ghost" onClick={onBack}>
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back
        </Button>
        <Button type="button" onClick={onImport} disabled={blocked}>
          Import history
        </Button>
      </div>
    </>
  );
}

function CompanyRow({
  company,
  ticker,
  operations,
  opening,
  isHeld,
  onChange,
}: {
  company: BrokerCompany;
  ticker: string | null;
  operations: number;
  opening: number;
  isHeld: boolean;
  onChange: (ticker: string | null) => void;
}) {
  const notListed = ticker === company.isin;
  const [draft, setDraft] = useState(notListed ? "" : (ticker ?? ""));
  const [message, setMessage] = useState<string | null>(null);
  const asked = useRef("");

  /** What is typed counts once Yahoo has said which company it is. */
  const check = async () => {
    const typed = draft.trim().toUpperCase();
    if (!typed || typed === ticker || typed === asked.current) return;
    asked.current = typed;
    onChange(null);
    if (!TICKER_RE.test(typed)) {
      setMessage("Not a ticker.");
      return;
    }
    setMessage("Looking it up…");
    try {
      const match = (await lookUpCompanies([typed]))[typed];
      if (asked.current !== typed) return;
      if (match.status === "found") {
        setDraft(match.ticker);
        setMessage(match.name);
        onChange(match.ticker);
      } else setMessage(match.status === "missing" ? "Not found." : "Could not be checked. Try again.");
      if (match.status === "unavailable") asked.current = "";
    } catch {
      asked.current = "";
      setMessage("Could not be checked. Try again.");
    }
  };

  return (
    <li className={cn("grid grid-cols-2 items-center gap-x-3 gap-y-1.5 py-2.5 text-xs", COLUMNS)}>
      <div className="col-span-2 min-w-0 sm:col-span-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-snow-peak">{company.name}</span>
          {isHeld ? <Badge variant="outline" className="text-[10px]">Held</Badge> : null}
          {ticker === null ? <Badge variant="golden" className="text-[10px]">Choose</Badge> : null}
        </div>
        <p className="truncate font-mono text-[10px] text-mist">
          {company.isin} · {company.brokerTickers.join(", ")} at the broker
        </p>
      </div>
      <div className="min-w-0">
        <Input
          value={draft}
          onChange={(e) => {
            asked.current = "";
            setDraft(e.target.value);
          }}
          onBlur={() => void check()}
          onKeyDown={(e) => {
            if (e.key === "Enter") void check();
          }}
          placeholder={notListed ? "Not listed" : "Ticker"}
          aria-label={`Ticker of ${company.name}`}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          className="h-8 font-mono text-base uppercase placeholder:normal-case sm:text-xs"
        />
        {message ? (
          <p className="mt-0.5 truncate text-[10px] text-mist" aria-live="polite" title={message}>
            {message}
          </p>
        ) : null}
        {ticker === null ? (
          <button
            type="button"
            className="mt-0.5 cursor-pointer text-[10px] text-mist underline underline-offset-2 hover:text-snow-peak"
            onClick={() => {
              setDraft("");
              setMessage("Valued at the price you traded at.");
              onChange(company.isin);
            }}
          >
            Not listed
          </button>
        ) : null}
      </div>
      <p className="text-right font-mono text-mist">
        <span className="font-sans text-[10px] sm:hidden">Operations </span>
        {operations}
      </p>
      <p className="col-start-2 text-right font-mono text-mist sm:col-start-auto">
        <span className="font-sans text-[10px] sm:hidden">Opening shares </span>
        {opening > 0 ? shares(opening) : "—"}
      </p>
    </li>
  );
}
