/**
 * Positions pasted as text, one per line: `symbol, shares, average price`.
 *
 *   Separators  Tab, semicolon or comma, decided line by line in that order.
 *   Decimals    With commas between the values, only a dot. With tabs or
 *               semicolons, a dot or a comma: whichever the line shows.
 *   Ambiguous   "1,234" may be 1.234 or 1234. Unless the line's other number
 *               settles it, it is an error for the user to fix, not a guess.
 */

/** What the snapshots route accepts: one ticker outside it fails the whole request. */
const TICKER_RE = /^[A-Z0-9.\-^]{1,12}$/;

export const PASTE_CURRENCIES = ["USD", "EUR", "GBP", "CZK"] as const;
export type PasteCurrency = (typeof PASTE_CURRENCIES)[number];

export interface ParsedPosition {
  /** The lines it came from, counted from 1. More than one when they were added up. */
  lines: number[];
  ticker: string;
  shares: number;
  price: number;
  /** The currency written beside the price, if any. */
  currency?: PasteCurrency;
}

export interface PasteError {
  line: number;
  text: string;
  reason: string;
  /** What could be read, for the user to complete. Empty when it could not. */
  ticker: string;
  shares: string;
  price: string;
}

export interface ParsedPaste {
  positions: ParsedPosition[];
  errors: PasteError[];
}

const HEADER_WORDS =
  /^(ticker|symbol|s[ií]mbolo|shares|acciones|quantity|qty|cantidad|units|(avg|average|mean)\b.*|(price|precio|cost|coste)\b.*)$/i;

const CURRENCY_MARKS: Array<[RegExp, PasteCurrency]> = [
  [/US\$|\$|USD/i, "USD"],
  [/€|EUR/i, "EUR"],
  [/£|GBP/i, "GBP"],
  [/Kč|CZK/i, "CZK"],
];

export function normalizeTicker(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isTicker(ticker: string): boolean {
  return TICKER_RE.test(ticker) && /[A-Z0-9]/.test(ticker);
}

/** A number typed in the preview: a dot for decimals, finite, above 0. */
export function parseAmount(raw: string): number | null {
  const text = raw.trim();
  if (!/^(\d+\.?\d*|\.\d+)(e-?\d+)?$/i.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Text for an input that `parseAmount` reads back as the same amount. */
export function amountText(value: number): string {
  return String(Number(value.toPrecision(12)));
}

type Decimal = "." | ",";
type Reading = { value: number; decimal?: Decimal } | { ambiguous: true } | null;

/** One number on its own, whichever way it is written. */
function readNumber(text: string, decimal?: Decimal): Reading {
  if (/^\d+$/.test(text)) return { value: Number(text) };
  // One mark followed by exactly three digits may be grouping thousands.
  if (/^[1-9]\d{0,2}[.,]\d{3}$/.test(text)) {
    if (!decimal) return { ambiguous: true };
    return { value: Number(text.includes(decimal) ? text.replace(",", ".") : text.replace(/[.,]/, "")) };
  }
  if (/^\d*[.,]\d+$/.test(text)) {
    return { value: Number(text.replace(",", ".")), decimal: text.includes(",") ? "," : "." };
  }
  const grouped = /^[1-9]\d{0,2}(?:([.,])\d{3})(?:\1\d{3})*(?:([.,])\d+)?$/.exec(text);
  if (grouped && grouped[1] !== grouped[2]) {
    const mark: Decimal = grouped[1] === "," ? "." : ",";
    return { value: Number(text.replaceAll(grouped[1], "").replace(",", ".")), decimal: mark };
  }
  return null;
}

/** The price without its currency, and which one it was. Null when it is in pence. */
function takeCurrency(raw: string): { text: string; currency?: PasteCurrency } | null {
  if (/GBX|GBp/.test(raw)) return null;
  for (const [mark, currency] of CURRENCY_MARKS) {
    if (mark.test(raw)) return { text: raw.replace(mark, "").trim(), currency };
  }
  return { text: raw };
}

function splitLine(line: string): { fields: string[]; separator: string } {
  const separator = line.includes("\t") ? "\t" : line.includes(";") ? ";" : ",";
  const fields = line.split(separator).map((f) => f.trim().replace(/^"(.*)"$/, "$1").trim());
  // Excel and CSV files leave empty columns at the end.
  while (fields.length > 3 && fields[fields.length - 1] === "") fields.pop();
  return { fields, separator };
}

/** Two column names and no numbers: one alone could be a company (COST). */
function isHeader(fields: string[]): boolean {
  return fields.filter((f) => HEADER_WORDS.test(f)).length >= 2 && fields.slice(1).every((f) => !/\d/.test(f));
}

/** Two lots of one company as one, at the average price weighted by shares. */
export function combine(
  a: { shares: number; price: number },
  b: { shares: number; price: number }
): { shares: number; price: number } {
  const shares = a.shares + b.shares;
  return { shares, price: (a.shares * a.price + b.shares * b.price) / shares };
}

function parseLine(raw: string, line: number): ParsedPosition | PasteError {
  const { fields, separator } = splitLine(raw);
  const ticker = normalizeTicker(fields[0] ?? "");
  const tickerOk = isTicker(ticker);
  const fail = (reason: string, shares = "", price = ""): PasteError => ({
    line,
    text: raw.trim(),
    reason,
    ticker: tickerOk ? ticker : (fields[0] ?? "").slice(0, 24),
    shares,
    price,
  });

  if (fields.length > 3) {
    return fail(
      separator === ","
        ? "Too many commas to tell the values apart. For decimal commas, separate the values with semicolons."
        : `Expected 3 values, found ${fields.length}.`
    );
  }
  if (fields.length < 3) return fail("Expected a symbol, the shares and the average price.");

  const priced = takeCurrency(fields[2]);
  // Spaces group thousands in some countries (1 234,56).
  const texts = [fields[1], priced?.text ?? ""].map((t) => t.replace(/(\d)[\s\u00a0\u202f](?=\d)/g, "$1"));
  // With commas between the values a dot can only be the decimal one.
  const alone = texts.map((t) => readNumber(t, separator === "," ? "." : undefined));
  const shown = new Set(alone.flatMap((n) => (n && "decimal" in n && n.decimal ? [n.decimal] : [])));
  const [decimal] = shown.size === 1 ? shown : [];
  const read = alone.map((n, i) => (n && "ambiguous" in n && decimal ? readNumber(texts[i], decimal) : n));

  const amounts = read.map((n) => (n && "value" in n && Number.isFinite(n.value) && n.value > 0 ? n.value : null));
  const [shares, price] = amounts;
  const [sharesText, priceText] = amounts.map((n) => (n === null ? "" : amountText(n)));

  if (!tickerOk) return fail(fields[0] ? "That is not a valid symbol." : "The symbol is missing.", sharesText, priceText);
  if (!priced) return fail("The price is in pence. Type it in pounds.", sharesText);
  const unclear = read.findIndex((n) => n && "ambiguous" in n);
  if (unclear >= 0) {
    return fail(`“${texts[unclear]}” can be read in two ways. Type the number you mean.`, sharesText, priceText);
  }
  if (shares === null) return fail("The shares must be a number above 0.", "", priceText);
  if (price === null) return fail("The price must be a number above 0.", sharesText);
  return { lines: [line], ticker, shares, price, ...(priced.currency ? { currency: priced.currency } : {}) };
}

export function parsePositions(text: string): ParsedPaste {
  const byTicker = new Map<string, ParsedPosition>();
  const errors: PasteError[] = [];
  let first = true;

  text
    .replace(/^\uFEFF/, "")
    .split(/\r\n|\r|\n/)
    .forEach((raw, index) => {
      if (!raw.replace(/[\s,;]/g, "")) return;
      const header = first && isHeader(splitLine(raw).fields);
      first = false;
      if (header) return;

      const result = parseLine(raw, index + 1);
      if ("reason" in result) {
        errors.push(result);
        return;
      }
      const before = byTicker.get(result.ticker);
      if (before && before.currency && result.currency && before.currency !== result.currency) {
        errors.push({
          line: index + 1,
          text: raw.trim(),
          reason: `Line ${before.lines[0]} has ${result.ticker} in another currency.`,
          ticker: result.ticker,
          shares: amountText(result.shares),
          price: "",
        });
        return;
      }
      byTicker.set(
        result.ticker,
        before
          ? { ...before, ...combine(before, result), currency: before.currency ?? result.currency, lines: [...before.lines, ...result.lines] }
          : result
      );
    });

  return { positions: [...byTicker.values()], errors };
}
