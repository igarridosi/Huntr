/**
 * npm run transcripts:import -- .transcripts/ELF-2027Q2.summary.json
 *
 * Checks a summary against the stored transcripts and saves it. Importing
 * the same quarter again replaces it. See README.md for the format.
 */

import { readFileSync } from "node:fs";
import { fail } from "./env";
import { parseQuarterKey, previousQuarter, quarterKey, quarterLabel } from "../../src/lib/transcripts/periods";
import { readStored, saveSummary } from "../../src/lib/transcripts/store";
import { checkSummary, type Transcripts } from "../../src/lib/transcripts/summary";
import { toTurns } from "../../src/lib/transcripts/turns";

const file = process.argv[2] ?? fail("Usage: npm run transcripts:import -- file.json");
let input: { ticker?: unknown; quarter?: unknown };
try {
  input = JSON.parse(readFileSync(file, "utf8"));
} catch (error) {
  fail(`${file}: ${(error as Error).message}`);
}

const period = parseQuarterKey(String(input?.quarter));
if (typeof input?.ticker !== "string" || !period) fail(`${file}: needs a "ticker" and a "quarter" such as "2027Q2"`);

const transcripts = new Map() as Map<string, ReturnType<typeof toTurns>> & Transcripts;
for (const p of [period, previousQuarter(period)]) {
  const turns = await readStored(input.ticker, p).catch((error: Error) => fail(error.message));
  if (turns) transcripts.set(quarterKey(p), toTurns(turns));
}

const checked = checkSummary(input, transcripts);
if ("errors" in checked) fail(`${file}: not imported, ${checked.errors.length} to fix`, ...checked.errors.map((e) => `  - ${e}`));
await saveSummary(checked.summary.ticker, period, checked.summary).catch((error: Error) => fail(error.message));
console.log(`${checked.summary.ticker} ${quarterLabel(period)}: summary saved`);
process.exit(0);
