/**
 * npm run transcripts:export -- ELF 2027Q2
 *
 * Writes that call's transcript and the one before to .transcripts/, which
 * git ignores, to write a summary from. What Huntr has stored is read from
 * there; what is missing is downloaded, stored, and counted against the
 * day's requests like anyone's. See README.md.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fail } from "./env";
import type { OpenFailure } from "../../src/lib/transcripts/api";
import { openTranscript } from "../../src/lib/transcripts/open";
import { parseQuarterKey, previousQuarter, quarterKey } from "../../src/lib/transcripts/periods";
import { toTurns } from "../../src/lib/transcripts/turns";

const DIR = ".transcripts";
const WHY: Record<OpenFailure, string> = {
  missing: "Alpha Vantage does not have it",
  cap_reached: "today's requests are spent (TRANSCRIPTS_DAILY_API_CAP); try after 00:00 UTC",
  limit: "Alpha Vantage accepts no more requests for now",
  error: "it could not be downloaded; check ALPHAVANTAGE_API_KEY and the connection",
  no_credits: "no credits",
  no_downloads: "no downloads left",
};

const [ticker = "", quarter = ""] = process.argv.slice(2).map((a) => a.toUpperCase());
const period = parseQuarterKey(quarter);
if (!/^[A-Z0-9.\-]{1,12}$/.test(ticker) || !period) fail("Usage: npm run transcripts:export -- ELF 2027Q2   (the company's fiscal quarter)");

let failed = false;
for (const p of [period, previousQuarter(period)]) {
  const name = `${ticker} ${quarterKey(p)}`;
  const got = await openTranscript(null, ticker, p).catch((error: Error) => fail(`${name}: ${error.message}`));
  if (got.outcome !== "ready") {
    console.error(`${name}: ${WHY[got.outcome]}`);
    failed = true;
    continue;
  }
  mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, `${ticker}-${quarterKey(p)}.json`);
  const turns = toTurns(got.turns).map(({ n, speaker, title, text }) => ({ turn: n, speaker, title, text }));
  writeFileSync(file, `${JSON.stringify({ ticker, quarter: quarterKey(p), turns }, null, 2)}\n`);
  console.log(`${name}: ${turns.length} turns, ${file}`);
}
process.exit(failed ? 1 : 0);
