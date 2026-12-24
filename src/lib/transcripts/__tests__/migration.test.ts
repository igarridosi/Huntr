import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

/**
 * How migration 017 behaves is tested against a real Postgres
 * (pipelines/sec-ingest/src/__tests__/transcripts.local.test.ts). This part
 * needs no database, so it runs in CI: nothing may reopen the tables.
 */
const DIR = path.join(process.cwd(), "supabase/migrations");
const TABLES = ["transcripts", "transcript_summaries", "transcript_credits", "transcript_api_usage"];
const FUNCTIONS = ["transcript_allowance", "transcript_open", "transcript_finish"];
const all = fs
  .readdirSync(DIR)
  .filter((f) => f.endsWith(".sql"))
  .map((f) => fs.readFileSync(path.join(DIR, f), "utf8").replace(/--[^\n]*/g, ""))
  .join("\n");
const statements = all.split(";").map((s) => s.replace(/\s+/g, " ").trim());

describe("the transcript tables stay on the server", () => {
  it.each(TABLES)("%s has RLS, no policy, and nothing granted to the API roles", (table) => {
    const name = new RegExp(`\\bpublic\\.${table}\\b`);
    const about = statements.filter((s) => name.test(s));
    expect(about.some((s) => /ENABLE ROW LEVEL SECURITY/i.test(s))).toBe(true);
    expect(about.some((s) => /^REVOKE ALL .*anon, authenticated/i.test(s))).toBe(true);
    expect(about.filter((s) => /^CREATE POLICY/i.test(s) || /^GRANT .* TO .*(anon|authenticated|public)$/i.test(s))).toEqual([]);
  });

  it.each(FUNCTIONS)("%s can only be called by the service role", (fn) => {
    const about = statements.filter((s) => s.includes(`FUNCTION public.${fn}(`));
    expect(about.some((s) => /^REVOKE EXECUTE .*FROM PUBLIC, anon, authenticated$/i.test(s))).toBe(true);
    expect(about.filter((s) => /^GRANT/i.test(s)).every((s) => /TO service_role$/.test(s))).toBe(true);
  });
});
