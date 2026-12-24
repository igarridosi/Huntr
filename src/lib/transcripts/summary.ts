import type { FiscalQuarter, TranscriptTurn } from "@/types/transcript";
import { parseQuarterKey, previousQuarter, quarterKey } from "./periods";

/**
 * A summary is written outside Huntr and imported. This says what one looks
 * like and refuses anything the transcripts do not back: every point cites
 * the turns it comes from, and every figure is in them or is a calculation
 * that shows its working. The format is documented in
 * scripts/transcripts/README.md.
 */

export interface Cite {
  /** "2027Q2" */
  quarter: string;
  /** Turn number, from 1. */
  turn: number;
}

export interface Calculation {
  /** As it is written in the text: "14.3%". */
  value: string;
  /** "(344.1 - 301.1) / 301.1 * 100", with figures from the cited turns. */
  operation: string;
}

export interface Point {
  text: string;
  cites: Cite[];
  calculated?: Calculation[];
}

export interface Metric {
  name: string;
  /** Null when the call did not give it. */
  previous: Point | null;
  current: Point | null;
}

export interface TranscriptSummary {
  ticker: string;
  quarter: string;
  /** Null only when there is no transcript of the quarter before. */
  previousQuarter: string | null;
  conclusion: Point;
  metrics: Metric[];
  beneathTheSurface: Point[];
  openQuestions: Point[];
  watchNext: { good: Point[]; bad: Point[] };
}

export type Transcripts = ReadonlyMap<string, readonly Pick<TranscriptTurn, "n" | "text">[]>;

// ── Figures ──────────────────────────────────────────────

interface Figure {
  shown: string;
  /** The number as written: 344.1 in "$344.1 million". */
  raw: number;
  /** With its scale: 344100000. */
  value: number;
  unit: "percent" | "points" | "times" | "scale" | null;
  /** Decimals written, for rounding. */
  decimals: number;
}

const UNITS: ReadonlyArray<[RegExp, Figure["unit"], number]> = [
  [/^(%|percent)$/, "percent", 1],
  [/^(bps|basis points?)$/, "points", 0.01],
  [/^(percentage points?|points?|pts?|pp)$/, "points", 1],
  [/^(x|times)$/, "times", 1],
  [/^(k|thousand)$/, "scale", 1e3],
  [/^(mn?|million)$/, "scale", 1e6],
  [/^(bn?|billion)$/, "scale", 1e9],
  [/^(tn?|trillion)$/, "scale", 1e12],
];
const FIGURE =
  /\d[\d,]*(?:\.\d+)?(?:[\s-]*(%|percentage points?\b|percent\b|basis points?\b|bps\b|points?\b|pts?\b|pp\b|times\b|thousand\b|million\b|billion\b|trillion\b)|(x|k|mn?|bn?|tn?)\b)?/gi;

const ONES = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const worth = (word: string) => (ONES.includes(word) ? ONES.indexOf(word) + 1 : (TENS.indexOf(word) + 2) * 10);
const SPELLED = new RegExp(
  `\\b(${[...ONES, ...TENS].join("|")})(?:[ -](${ONES.slice(0, 9).join("|")}))?( hundred)?(?=[\\s-]+(?:percent|percentage|basis|points?|times|thousand|million|billion|trillion)\\b)`,
  "gi"
);
/** Names of periods and filings: no figure in them. */
const LABELS = /\b20\d{2}Q[1-4]\b|\b[QH][1-4]\b|\b[1-4][QH]\b|\b(?:10|20|8|6)-[KQF]\b/gi;
/** GLP-1, H100: a name, which must be written the same way in the call. */
const CODES = /\b[A-Z]+-?\d+[A-Za-z0-9]*\b/g;

function read(text: string): { figures: Figure[]; codes: string[] } {
  let plain = text
    .replace(LABELS, " ")
    .replace(/\b(USD|EUR|GBP|CHF|JPY|CNY|DKK|SEK)(?=\d)/g, "$1 ")
    .replace(/\bFY ?'?(\d{2})\b/gi, "20$1")
    .replace(/\bFY(?=\d)/gi, "")
    // "fourteen percent" is a figure too.
    .replace(SPELLED, (_, a: string, b?: string, hundred?: string) =>
      String((worth(a.toLowerCase()) + (b ? worth(b.toLowerCase()) : 0)) * (hundred ? 100 : 1))
    );
  const codes = plain.match(CODES) ?? [];
  plain = plain.replace(CODES, " ");
  const figures = [...plain.matchAll(FIGURE)].map((m): Figure => {
    const digits = /^[\d,]+(?:\.\d+)?/.exec(m[0])![0].replace(/,/g, "");
    const word = (m[1] ?? m[2] ?? "").toLowerCase().replace(/\s+/g, " ");
    const [, unit, scale] = UNITS.find(([re]) => re.test(word)) ?? [null, null, 1];
    const raw = Number(digits);
    return { shown: m[0].trim().replace(/,$/, ""), raw, value: raw * scale, unit, decimals: digits.split(".")[1]?.length ?? 0 };
  });
  return { figures, codes };
}

const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** A unit may be left unsaid ("$300 to $310 million") but never changed. */
const matches = (said: Figure, heard: Figure) =>
  said.unit && heard.unit ? said.unit === heard.unit && same(said.value, heard.value) : same(said.raw, heard.raw) || same(said.value, heard.value);

/** + - * / and parentheses, nothing else. Null when it is not that. */
export function evaluate(operation: string): number | null {
  const tokens = operation.replace(/[×·]/g, "*").replace(/÷/g, "/").replace(/[−–]/g, "-").match(/\d[\d,]*(?:\.\d+)?|[-+*/()]|\S/g) ?? [];
  let at = 0;
  const atom = (): number => {
    const token = tokens[at++];
    if (token === "(") {
      const inner = sum();
      return tokens[at++] === ")" ? inner : NaN;
    }
    if (token === "-") return -atom();
    return token && /^\d/.test(token) ? Number(token.replace(/,/g, "")) : NaN;
  };
  const product = (): number => {
    let value = atom();
    while (tokens[at] === "*" || tokens[at] === "/") value = tokens[at++] === "*" ? value * atom() : value / atom();
    return value;
  };
  function sum(): number {
    let value = product();
    while (tokens[at] === "+" || tokens[at] === "-") value = tokens[at++] === "+" ? value + product() : value - product();
    return value;
  }
  const result = sum();
  return at === tokens.length && Number.isFinite(result) ? result : null;
}

/** Turning a ratio into a percentage or a change needs these; they are nobody's figure. */
const CONSTANTS = new Set([1, 100, 1000]);

// ── Advice ───────────────────────────────────────────────

/** Not a full guard, only the usual ways of saying it. */
const ADVICE = [
  /\b(we|i) (recommend|suggest|advise)\b/i,
  /\b(strong )?(buy|sell|hold) (rating|recommendation|the stock|the shares|shares)\b/i,
  /\b(price target|target price|fair value|(over|under)valued|(over|under)weight|good entry point)\b/i,
  /\b(your|my) (portfolio|position|holdings?|shares|stake)\b/i,
  /\binvestors should\b/i,
];

// ── The check ────────────────────────────────────────────

const LIMITS = { text: 600, name: 80, points: 10, metrics: 15, cites: 6 };

/** The summary, or everything that is wrong with it. */
export function checkSummary(input: unknown, transcripts: Transcripts): { summary: TranscriptSummary } | { errors: string[] } {
  const errors: string[] = [];
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

  const object = (v: unknown, where: string, required: string[], optional: string[] = []): Record<string, unknown> | null => {
    if (!isObject(v)) {
      errors.push(`${where}: must be an object`);
      return null;
    }
    for (const key of required) if (!(key in v)) errors.push(`${where}: "${key}" is missing`);
    for (const key of Object.keys(v)) if (![...required, ...optional].includes(key)) errors.push(`${where}: "${key}" is not part of the format`);
    return v;
  };
  const string = (v: unknown, where: string, max: number): string => {
    if (typeof v !== "string" || !v.trim()) errors.push(`${where}: must be text`);
    else if (v.length > max) errors.push(`${where}: ${v.length} characters, ${max} at most`);
    else return v.trim();
    return "";
  };
  const list = (v: unknown, where: string, min: number, max: number): unknown[] => {
    if (!Array.isArray(v)) errors.push(`${where}: must be a list`);
    else if (v.length < min || v.length > max) errors.push(`${where}: has ${v.length}, must have ${min} to ${max}`);
    else return v;
    return [];
  };

  const root = object(input, "summary", ["ticker", "quarter", "previousQuarter", "conclusion", "metrics", "beneathTheSurface", "openQuestions", "watchNext"]);
  if (!root) return { errors };

  const ticker = string(root.ticker, "ticker", 12);
  if (ticker && !/^[A-Z0-9.\-]+$/.test(ticker)) errors.push("ticker: must be a symbol in capitals");
  const period = typeof root.quarter === "string" ? parseQuarterKey(root.quarter) : null;
  if (!period) return { errors: [...errors, 'quarter: must be a fiscal quarter such as "2027Q2"'] };
  const quarter = quarterKey(period);
  const before = quarterKey(previousQuarter(period));
  if (root.previousQuarter !== null && root.previousQuarter !== before) errors.push(`previousQuarter: must be "${before}", or null without its transcript`);
  const previous = root.previousQuarter === before ? before : null;
  for (const key of [quarter, previous]) if (key && !transcripts.has(key)) errors.push(`${key}: its transcript is not stored; export it first`);

  const years = [period, previousQuarter(period)].flatMap((p: FiscalQuarter) => [p.year - 1, p.year, p.year + 1]);

  const cites = (v: unknown, where: string): { cites: Cite[]; texts: string[] } => {
    const found: Cite[] = [];
    const texts: string[] = [];
    list(v, `${where}.cites`, 1, LIMITS.cites).forEach((entry, i) => {
      const at = `${where}.cites[${i}]`;
      const cite = object(entry, at, ["quarter", "turn"]);
      if (!cite) return;
      if (cite.quarter !== quarter && (previous === null || cite.quarter !== previous)) {
        errors.push(`${at}: cites ${String(cite.quarter)}, which is not one of this summary's quarters`);
        return;
      }
      const turn = transcripts.get(cite.quarter as string)?.find((t) => t.n === cite.turn);
      if (!turn) {
        errors.push(`${at}: ${cite.quarter} has no turn ${String(cite.turn)}`);
        return;
      }
      found.push({ quarter: cite.quarter as string, turn: turn.n });
      texts.push(turn.text);
    });
    return { cites: found, texts };
  };

  /** Every figure in `text` is in the cited turns or in `calculations`. */
  const figures = (text: string, where: string, texts: string[], calculations: Calculation[]) => {
    const heard = read(texts.join("\n"));
    const worked: Figure[] = [];
    calculations.forEach(({ value, operation }, i) => {
      const at = `${where}.calculated[${i}]`;
      const [result, ...rest] = read(value).figures;
      if (!result || rest.length > 0) return void errors.push(`${at}: "${value}" must be one figure`);
      if (!text.includes(value)) errors.push(`${at}: "${value}" is not in the text as written`);
      const invented = read(operation).figures.filter((f) => !CONSTANTS.has(f.raw) && !heard.figures.some((h) => matches(f, h)));
      for (const f of invented) errors.push(`${at}: ${f.shown} is not in the cited turns`);
      const answer = evaluate(operation);
      if (answer === null) return void errors.push(`${at}: "${operation}" is not a sum that can be worked out (numbers, + - * / and parentheses)`);
      const rounding = 0.5 * 10 ** -result.decimals + 1e-9;
      const fits = [1, result.unit === "scale" ? result.value / result.raw : 1].some((scale) => Math.abs(Math.abs(answer) / scale - result.raw) <= rounding);
      if (!fits) errors.push(`${at}: "${operation}" gives ${Number(answer.toFixed(4))}, not ${value}`);
      worked.push(result);
    });
    const said = read(text);
    for (const f of said.figures) {
      const isYear = !f.unit && f.decimals === 0 && years.includes(f.raw) && !f.shown.includes(",");
      if (!isYear && ![...heard.figures, ...worked].some((h) => matches(f, h))) {
        errors.push(`${where}: "${f.shown}" is not in the cited turns; cite where it was said, or give the calculation`);
      }
    }
    for (const code of said.codes) {
      if (!heard.codes.some((c) => c.toLowerCase() === code.toLowerCase())) errors.push(`${where}: "${code}" is not in the cited turns`);
    }
    for (const rule of ADVICE) {
      const advice = rule.exec(text);
      if (advice) errors.push(`${where}: "${advice[0]}" reads as investment advice or a personal position`);
    }
  };

  const readPoint = (v: unknown, where: string): { point: Point; texts: string[] } | null => {
    const point = object(v, where, ["text", "cites"], ["calculated"]);
    if (!point) return null;
    const text = string(point.text, `${where}.text`, LIMITS.text);
    const cited = cites(point.cites, where);
    const calculated = "calculated" in point
      ? list(point.calculated, `${where}.calculated`, 1, LIMITS.points).flatMap((entry, i): Calculation[] => {
          const at = `${where}.calculated[${i}]`;
          const c = object(entry, at, ["value", "operation"]);
          return c ? [{ value: string(c.value, `${at}.value`, 40), operation: string(c.operation, `${at}.operation`, 200) }] : [];
        })
      : [];
    if (text && cited.texts.length > 0) figures(text, where, cited.texts, calculated.filter((c) => c.value && c.operation));
    return { point: { text, cites: cited.cites, ...(calculated.length > 0 ? { calculated } : {}) }, texts: cited.texts };
  };
  const EMPTY: Point = { text: "", cites: [] };
  const point = (v: unknown, where: string) => readPoint(v, where)?.point ?? EMPTY;
  const points = (v: unknown, where: string, min: number) => list(v, where, min, LIMITS.points).map((p, i) => point(p, `${where}[${i}]`));

  const conclusion = point(root.conclusion, "conclusion");
  // A full stop after a lower-case letter, a digit or a sign: "U.S. Retail" is not two sentences.
  if (conclusion.text.split(/(?<=[a-z0-9%)][.!?])\s+(?=\S)/).length > 2) errors.push("conclusion: one or two sentences");

  const metrics = list(root.metrics, "metrics", 1, LIMITS.metrics).map((v, i): Metric => {
    const where = `metrics[${i}]`;
    const metric = object(v, where, ["name", "previous", "current"]);
    const name = string(metric?.name, `${where}.name`, LIMITS.name);
    const cell = (side: "previous" | "current") => (metric?.[side] === null || !metric ? null : readPoint(metric[side], `${where}.${side}`));
    const [was, now] = [cell("previous"), cell("current")];
    if (metric && !was && !now) errors.push(`${where}: has no figure for either quarter`);
    if (name) figures(name, `${where}.name`, [...(was?.texts ?? []), ...(now?.texts ?? [])], []);
    return { name, previous: was?.point ?? null, current: now?.point ?? null };
  });
  const beneathTheSurface = points(root.beneathTheSurface, "beneathTheSurface", 1);
  const openQuestions = points(root.openQuestions, "openQuestions", 0);
  const watch = object(root.watchNext, "watchNext", ["good", "bad"]);
  const watchNext = { good: points(watch?.good, "watchNext.good", 1), bad: points(watch?.bad, "watchNext.bad", 1) };

  return errors.length > 0
    ? { errors }
    : { summary: { ticker, quarter, previousQuarter: previous, conclusion, metrics, beneathTheSurface, openQuestions, watchNext } };
}
