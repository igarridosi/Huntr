/**
 * Reads a broker's history export (Trading 212). Columns are found by name:
 * they change from one file to the next. Only the ones named here are read;
 * the free-text notes, which can hold bank details, are never looked at.
 */

export interface BrokerTrade {
  id: string;
  isin: string;
  /** The broker's ticker: an exchange code, which may be another company's elsewhere. */
  brokerTicker: string;
  name: string;
  side: "buy" | "sell";
  shares: number;
  price: number;
  priceCurrency: string;
  /** Positive, fees included. Zero for shares given away. */
  total: number;
  totalCurrency: string;
  realized: number;
  realizedCurrency: string;
  executedAt: string;
}

export interface BrokerSplit {
  id: string;
  isin: string;
  name: string;
  ratio: number;
  executedAt: string;
}

export interface BrokerHistory {
  trades: BrokerTrade[];
  splits: BrokerSplit[];
  deposits: number;
  withdrawals: number;
  /** The day of the earliest row, whatever it is. */
  from: string;
  to: string;
  /** Rows that were in more than one file. */
  repeated: number;
  hasDividends: boolean;
  /** What could not be read, and would make the result wrong. */
  problems: string[];
}

/** Rows of a CSV file. Quoted fields may hold commas, quotes and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const endRow = () => {
    row.push(field.trim());
    field = "";
    if (row.some(Boolean)) rows.push(row);
    row = [];
  };
  const source = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (source[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n") endRow();
    else if (ch !== "\r") field += ch;
  }
  endRow();
  return rows;
}

const COLUMNS = {
  action: ["action"],
  time: ["time (utc)", "time"],
  isin: ["isin"],
  ticker: ["ticker"],
  name: ["name"],
  id: ["id"],
  shares: ["no. of shares"],
  price: ["price / share"],
  priceCurrency: ["currency (price / share)"],
  result: ["result"],
  resultCurrency: ["currency (result)"],
  total: ["total"],
  totalCurrency: ["currency (total)"],
} as const;
type Column = keyof typeof COLUMNS;
const REQUIRED: Column[] = ["action", "time", "isin", "ticker", "shares", "price", "priceCurrency", "total", "totalCurrency"];

function findColumns(header: string[]): Record<Column, number> | null {
  const names = header.map((h) => h.toLowerCase());
  const found = Object.fromEntries(
    Object.entries(COLUMNS).map(([key, options]) => [key, options.map((o) => names.indexOf(o)).find((i) => i >= 0) ?? -1])
  ) as Record<Column, number>;
  return REQUIRED.every((key) => found[key] >= 0) ? found : null;
}

export function isBrokerHistory(text: string): boolean {
  return findColumns(parseCsv(text.slice(0, text.indexOf("\n") + 1 || undefined))[0] ?? []) !== null;
}

/** The export's times are UTC, with or without saying so. */
function readTime(raw: string): string | null {
  const iso = raw.trim().replace(" ", "T");
  const parsed = new Date(/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/** GBX is pence, whatever the amount is. */
function money(raw: string, currency: string): { amount: number; currency: string } {
  const amount = raw === "" ? Number.NaN : Number(raw);
  return currency === "GBX" || currency === "GBp" ? { amount: amount / 100, currency: "GBP" } : { amount, currency };
}

/** Rows that move no shares. */
const NO_SHARES_RE = /^(dividend|interest|currency conversion|lending|card |spending|cashback)|\bfee\b/;

/** Null when one of the files is not a broker's history. */
export function readBrokerHistory(files: readonly string[]): BrokerHistory | null {
  const history: BrokerHistory = {
    trades: [], splits: [], deposits: 0, withdrawals: 0, from: "", to: "", repeated: 0, hasDividends: false, problems: [],
  };
  const seen = new Set<string>();
  const closes: Array<{ isin: string; time: string; shares: number }> = [];
  const opens: Array<{ id: string; isin: string; name: string; time: string; shares: number }> = [];

  for (const file of files) {
    const [header, ...rows] = parseCsv(file);
    const columns = header && findColumns(header);
    if (!columns) return null;

    for (const row of rows) {
      const read = (key: Column) => (columns[key] >= 0 ? (row[columns[key]] ?? "") : "");
      const action = read("action").toLowerCase();
      const time = readTime(read("time"));
      if (!action || !time) {
        history.problems.push("A row has no action or no date.");
        continue;
      }
      const isin = read("isin").toUpperCase();
      const id = read("id") || [action, time, isin, read("shares"), read("total")].join("|");
      if (seen.has(id)) {
        history.repeated += 1;
        continue;
      }
      seen.add(id);

      const day = time.slice(0, 10);
      if (!history.from || day < history.from) history.from = day;
      if (day > history.to) history.to = day;

      if (action.startsWith("dividend (")) history.hasDividends = true;
      if (NO_SHARES_RE.test(action)) continue;
      if (action === "deposit") history.deposits += 1;
      else if (action === "withdrawal") history.withdrawals += 1;
      if (action === "deposit" || action === "withdrawal") continue;

      const label = read("name") || read("ticker") || isin;
      const shares = Number(read("shares"));
      if (!isin || !(shares > 0)) {
        history.problems.push(`"${read("action")}" on ${day} could not be read.`);
        continue;
      }
      if (action === "stock split close") closes.push({ isin, time, shares });
      else if (action === "stock split open") opens.push({ id, isin, name: label, time, shares });
      else {
        const isGift = action.includes("distribution");
        const side = /\bsell\b/.test(action) ? "sell" : isGift || /\bbuy\b/.test(action) ? "buy" : null;
        const price = money(read("price"), read("priceCurrency"));
        const total = money(read("total"), read("totalCurrency"));
        if (!side || !(price.amount >= 0) || !Number.isFinite(total.amount) || !price.currency || !total.currency) {
          history.problems.push(`"${read("action")}" of ${label} on ${day} could not be read.`);
          continue;
        }
        const realized = money(read("result"), read("resultCurrency"));
        history.trades.push({
          id, isin, side, shares,
          brokerTicker: read("ticker").toUpperCase(),
          name: label,
          price: price.amount,
          priceCurrency: price.currency,
          total: Math.abs(total.amount),
          totalCurrency: total.currency,
          realized: side === "sell" && Number.isFinite(realized.amount) ? realized.amount : 0,
          realizedCurrency: realized.currency || total.currency,
          executedAt: time,
        });
      }
    }
  }

  // A split is two rows: the old shares out, the new ones in.
  for (const open of opens) {
    const at = closes.findIndex((c) => c.isin === open.isin && Math.abs(Date.parse(c.time) - Date.parse(open.time)) < 86_400_000);
    if (at < 0) {
      history.problems.push(`The split of ${open.name} on ${open.time.slice(0, 10)} is incomplete.`);
      continue;
    }
    const [close] = closes.splice(at, 1);
    history.splits.push({ id: open.id, isin: open.isin, name: open.name, ratio: open.shares / close.shares, executedAt: open.time });
  }
  for (const close of closes) history.problems.push(`The split of ${close.isin} on ${close.time.slice(0, 10)} is incomplete.`);

  history.trades.sort((a, b) => a.executedAt.localeCompare(b.executedAt));
  return history;
}
