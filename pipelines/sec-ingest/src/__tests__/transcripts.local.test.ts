import { readFileSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Migration 017 (earnings call transcripts) against a real Postgres: the
 * credits, the ceilings and the "one download at a time" rule live in SQL,
 * and only a real server shows whether they hold when requests overlap.
 *
 * It has nothing to do with the SEC ingest; it is here for its test bed.
 * Skipped unless SEC_INGEST_LOCAL=1: `npm run local:up`, then
 * `npm run test:local`. Invented accounts and transcripts only.
 */
const LOCAL = process.env.SEC_INGEST_LOCAL === "1";
const ADMIN_URL = "postgres://postgres:postgres@localhost:54339/postgres";
const sql = (path: string) => readFileSync(new URL(`../../../../supabase/${path}`, import.meta.url), "utf8");

const ANA = "00000000-0000-4000-8000-00000000000a";
const BO = "00000000-0000-4000-8000-00000000000b";
const TURNS = [{ speaker: "Ana Ruiz", title: "CFO", content: "Sales grew 5%.", sentiment: null }];

interface Opened {
  outcome: "ready" | "missing" | "busy" | "no_credits" | "no_downloads" | "cap_reached" | "download";
  turns?: unknown;
  lease?: string;
  day?: string;
}

describe.skipIf(!LOCAL)("migration 017, transcripts", () => {
  let admin: ReturnType<typeof postgres>;
  /** Many connections, each as the service role: every call is its own transaction, like PostgREST. */
  let server: ReturnType<typeof postgres>;

  beforeAll(async () => {
    admin = postgres(ADMIN_URL, { onnotice: () => {}, max: 1 });
    server = postgres(ADMIN_URL, { onnotice: () => {}, max: 20, connection: { role: "service_role" } });
    await admin.unsafe("create schema if not exists auth; create table if not exists auth.users (id uuid primary key)");
    await admin.unsafe(sql("rollbacks/017_transcripts_down.sql"));
    await admin.unsafe(sql("migrations/017_transcripts.sql"));
    // Applying it twice changes nothing.
    await admin.unsafe(sql("migrations/017_transcripts.sql"));
  });
  afterAll(async () => {
    await admin.unsafe(sql("rollbacks/017_transcripts_down.sql"));
    await admin.unsafe("drop schema auth cascade");
    await Promise.all([admin.end({ timeout: 5 }), server.end({ timeout: 5 })]);
  });
  beforeEach(async () => {
    await admin`truncate public.transcripts, public.transcript_summaries, public.transcript_credits, public.transcript_api_usage`;
    await admin`delete from auth.users`;
    await admin`insert into auth.users (id) values (${ANA}), (${BO})`;
  });

  const open = async (user: string | null, ticker: string, quarter = 2, cap = 10) => {
    const [row] = await server<{ r: Opened }[]>`select public.transcript_open(${user}, ${ticker}, 2027, ${quarter}, 3, 4, ${cap}) as r`;
    return row.r;
  };
  const finish = async (user: string | null, ticker: string, got: Opened, turns: typeof TURNS | null, missing = false, quarter = 2) => {
    await server`select public.transcript_finish(${user}, ${got.day!}, ${ticker}, 2027, ${quarter}, ${got.lease!}, ${turns ? server.json(turns) : null}, ${missing})`;
  };
  const used = async (user: string) => {
    const [row] = await server<{ r: { companies: string[]; downloads: number } }[]>`select public.transcript_allowance(${user}) as r`;
    return row.r;
  };
  const sent = async () => (await admin<{ used: number }[]>`select coalesce(sum(used), 0)::int as used from public.transcript_api_usage`)[0].used;
  const stored = async (...tickers: string[]) => {
    for (const ticker of tickers) {
      for (const quarter of [1, 2]) {
        await admin`insert into public.transcripts (ticker, fiscal_year, fiscal_quarter, status, turns) values (${ticker}, 2027, ${quarter}, 'found', ${admin.json(TURNS)})`;
      }
    }
  };

  it("opens three companies a day, refuses the fourth, and reopens free", async () => {
    await stored("A", "B", "C", "D");
    for (const t of ["A", "B", "C"]) expect(await open(ANA, t)).toEqual({ outcome: "ready", turns: TURNS });
    expect(await open(ANA, "D")).toEqual({ outcome: "no_credits" });
    // Same company, another quarter: free.
    expect((await open(ANA, "A", 1)).outcome).toBe("ready");
    expect(await used(ANA)).toEqual({ companies: ["A", "B", "C"], downloads: 0 });
    // Someone else's credits are theirs, and what is stored sends nothing.
    expect((await open(BO, "D")).outcome).toBe("ready");
    expect(await sent()).toBe(0);
  });

  it("gives new credits the next UTC day", async () => {
    await stored("A", "B", "C", "D");
    for (const t of ["A", "B", "C"]) await open(ANA, t);
    await admin`update public.transcript_credits set day = day - 1`;
    expect((await open(ANA, "D")).outcome).toBe("ready");
  });

  it("does not let eight tabs open more than three companies", async () => {
    const names = ["A", "B", "C", "D", "E", "F", "G", "H"];
    await stored(...names);
    const got = await Promise.all(names.map((t) => open(ANA, t)));
    expect(got.filter((g) => g.outcome === "ready")).toHaveLength(3);
    expect(got.filter((g) => g.outcome === "no_credits")).toHaveLength(5);
  });

  it("sends one request when twelve ask for the same transcript at once", async () => {
    const got = await Promise.all(Array.from({ length: 12 }, (_, i) => open(i % 2 ? ANA : BO, "ELF")));
    expect(got.filter((g) => g.outcome === "download")).toHaveLength(1);
    expect(got.filter((g) => g.outcome === "busy")).toHaveLength(11);
    expect(await sent()).toBe(1);
    const winner = (await used(ANA)).companies.length ? ANA : BO;
    await finish(winner, "ELF", got.find((g) => g.lease)!, TURNS);
    expect(await open(ANA, "ELF")).toEqual({ outcome: "ready", turns: TURNS });
    expect(await open(BO, "ELF")).toEqual({ outcome: "ready", turns: TURNS });
    expect(await sent()).toBe(1);
  });

  it("gives the credit back when nothing came, and keeps the request counted", async () => {
    const got = await open(ANA, "NONE");
    expect((await used(ANA)).companies).toEqual(["NONE"]);
    await finish(ANA, "NONE", got, null, true);
    expect(await used(ANA)).toEqual({ companies: [], downloads: 1 });
    // Remembered for a day, without another request or credit.
    expect(await open(ANA, "NONE")).toEqual({ outcome: "missing" });
    expect(await sent()).toBe(1);
    await admin`update public.transcripts set expires_at = now() - interval '1 second'`;
    expect((await open(ANA, "NONE")).outcome).toBe("download");
    expect(await sent()).toBe(2);
  });

  it("does not remember a failure", async () => {
    await finish(ANA, "ELF", await open(ANA, "ELF"), null);
    expect(await admin`select 1 from public.transcripts`).toHaveLength(0);
    expect((await open(ANA, "ELF")).outcome).toBe("download");
  });

  it("keeps the credit when another quarter of the company was delivered", async () => {
    await stored("A");
    await open(ANA, "A");
    await finish(ANA, "A", await open(ANA, "A", 3), null, true, 3);
    expect((await used(ANA)).companies).toEqual(["A"]);
  });

  it("keeps the credit while one of two downloads is still under way", async () => {
    const [q1, q2] = [await open(ANA, "A", 1), await open(ANA, "A", 2)];
    await finish(ANA, "A", q1, null, true, 1);
    expect((await used(ANA)).companies).toEqual(["A"]);
    await finish(ANA, "A", q2, null, true, 2);
    expect((await used(ANA)).companies).toEqual([]);
  });

  it("frees what a download that never came back was holding", async () => {
    await open(ANA, "ELF");
    await admin`update public.transcripts set expires_at = now() - interval '1 second'`;
    await admin`update public.transcript_credits set reserved_until = now() - interval '1 second'`;
    expect((await used(ANA)).companies).toEqual([]);
    expect((await open(BO, "ELF")).outcome).toBe("download");
  });

  it("allows four downloads a day per account, failed ones included", async () => {
    for (const t of ["A", "B", "C", "D"]) await finish(ANA, t, await open(ANA, t), null);
    expect(await open(ANA, "E")).toEqual({ outcome: "no_downloads" });
    await stored("F");
    expect((await open(ANA, "F")).outcome).toBe("ready");
  });

  it("holds the ceiling for the whole site, even at once and for the scripts", async () => {
    const got = await Promise.all(Array.from({ length: 15 }, (_, i) => open(null, `T${i}`, 2, 10)));
    expect(got.filter((g) => g.outcome === "download")).toHaveLength(10);
    expect(await sent()).toBe(10);
    expect(await open(ANA, "ELF")).toEqual({ outcome: "cap_reached" });
    expect(await used(ANA)).toEqual({ companies: [], downloads: 0 });
    // What is stored still opens.
    await stored("F");
    expect((await open(ANA, "F")).outcome).toBe("ready");
  });

  it("forgets the credits with the account", async () => {
    await stored("A");
    await open(ANA, "A");
    await admin`delete from auth.users where id = ${ANA}`;
    expect(await admin`select 1 from public.transcript_credits`).toHaveLength(0);
  });

  it.each(["anon", "authenticated"])("is closed to %s", async (role) => {
    await stored("A");
    const api = postgres(ADMIN_URL, { onnotice: () => {}, max: 1, connection: { role } });
    try {
      for (const table of ["transcripts", "transcript_summaries", "transcript_credits", "transcript_api_usage"]) {
        await expect(api.unsafe(`select * from public.${table}`)).rejects.toThrow(/permission denied/);
        await expect(api.unsafe(`delete from public.${table}`)).rejects.toThrow(/permission denied/);
      }
      await expect(api`select public.transcript_open(${ANA}, 'A', 2027, 2, 3, 4, 10)`).rejects.toThrow(/permission denied/);
      await expect(api`select public.transcript_allowance(${ANA})`).rejects.toThrow(/permission denied/);
      await expect(api`select public.transcript_finish(${ANA}, '2026-01-01', 'A', 2027, 2, ${ANA}, null, false)`).rejects.toThrow(/permission denied/);
    } finally {
      await api.end({ timeout: 5 });
    }
    const rls = await admin<{ n: number }[]>`
      select count(*)::int as n from pg_class c left join pg_policy p on p.polrelid = c.oid
      where c.relname in ('transcripts', 'transcript_summaries', 'transcript_credits', 'transcript_api_usage')
        and c.relrowsecurity and p.oid is null`;
    expect(rls[0].n).toBe(4);
  });
});
