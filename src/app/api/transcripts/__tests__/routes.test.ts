import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { user, rpc, summaryRow, fetchCall, quarters, cooldown } = vi.hoisted(() => ({
  user: { id: null as string | null },
  rpc: vi.fn(),
  summaryRow: { data: null as unknown, error: null as { message: string } | null },
  fetchCall: vi.fn(),
  quarters: vi.fn(),
  cooldown: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: user.id ? { id: user.id } : null } }) } }),
}));
vi.mock("@/lib/supabase/admin", () => {
  const list = Object.assign(Promise.resolve({ data: [{ fiscal_year: 2027, fiscal_quarter: 1 }], error: null }), { eq: () => list });
  const query = { eq: () => list, match: () => ({ maybeSingle: async () => summaryRow }) };
  return { createAdminClient: () => ({ rpc, from: () => ({ select: () => query }) }) };
});
vi.mock("@/lib/api/alphavantage", () => ({ fetchEarningsCallTranscript: fetchCall, readAlphaThrottleState: cooldown }));
vi.mock("@/lib/api/yahoo", () => ({ getReportedQuarters: quarters }));

import { GET as status } from "../status/route";
import { GET as periods } from "../periods/route";
import { POST as open } from "../open/route";

const TURNS = [{ speaker: "Ana Ruiz", title: "CFO", content: "<b>Sales</b> grew.", sentiment: null }];
const DOWNLOAD = { outcome: "download", lease: "lease-1", day: "2026-12-24" };
const post = (body: unknown = { ticker: "elf", quarter: "2027Q2" }) =>
  open(new NextRequest("http://localhost/api/transcripts/open", { method: "POST", body: JSON.stringify(body) }));
const list = (query = "?ticker=elf") => periods(new NextRequest(`http://localhost/api/transcripts/periods${query}`));

/** What the database answers to each transcript_open, in order; the last one repeats. */
const database = (...answers: unknown[]) => {
  rpc.mockImplementation(async (fn: string) => {
    if (fn === "transcript_open") return { data: answers.length > 1 ? answers.shift() : answers[0], error: null };
    if (fn === "transcript_allowance") return { data: { companies: ["ELF"], downloads: 1 }, error: null };
    return { data: null, error: null };
  });
};
const called = (fn: string) => rpc.mock.calls.filter((c) => c[0] === fn).map((c) => c[1]);

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("ALPHAVANTAGE_API_KEY", "key");
  vi.stubEnv("TRANSCRIPTS_ACCESS", "accounts");
  vi.stubEnv("TRANSCRIPTS_OWNER_IDS", "owner-1, owner-2");
  vi.spyOn(console, "error").mockImplementation(() => {});
  user.id = "reader";
  Object.assign(summaryRow, { data: null, error: null });
  rpc.mockReset();
  database({ outcome: "ready", turns: TURNS });
  fetchCall.mockReset().mockResolvedValue({ status: "found", turns: TURNS });
  cooldown.mockReset().mockResolvedValue(null);
  quarters.mockReset().mockResolvedValue([{ fiscal: "2Q2027", ended: "2026-09-30", reported: "2026-11-04" }]);
});

describe("who gets in", () => {
  it("shows a guest nothing but that an account is needed", async () => {
    user.id = null;
    expect(await (await status()).json()).toEqual({ access: "guest" });
    for (const response of [await post(), await list()]) {
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain("Sales");
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([undefined, "owner", "account", "ACCOUNTS"])("is for the owners alone when set to %s", async (mode) => {
    if (mode === undefined) delete process.env.TRANSCRIPTS_ACCESS;
    else vi.stubEnv("TRANSCRIPTS_ACCESS", mode);
    for (const id of ["reader", null]) {
      user.id = id;
      expect(await (await status()).json()).toEqual({ access: "closed" });
      expect((await post()).status).toBe(403);
      expect((await list()).status).toBe(403);
    }
    expect(rpc).not.toHaveBeenCalled();
    user.id = "owner-2";
    expect((await (await status()).json()).access).toBe("open");
    expect((await post()).status).toBe(200);
  });

  it("lets nobody in without a list of owners", async () => {
    vi.stubEnv("TRANSCRIPTS_ACCESS", "owner");
    vi.stubEnv("TRANSCRIPTS_OWNER_IDS", "");
    expect((await post()).status).toBe(403);
  });

  it("is never kept by a shared cache", async () => {
    const answers = [await status(), await list(), await post(), await post({})];
    user.id = null;
    answers.push(await status(), await list(), await post());
    for (const response of answers) expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("opening a transcript", () => {
  it("hands over what is stored without downloading", async () => {
    const body = await (await post()).json();
    expect(body).toMatchObject({ outcome: "ready", ticker: "ELF", year: 2027, quarter: 2, summary: null, summaryFailed: false, allowance: { companies: ["ELF"] } });
    // As it came: the page writes it as text.
    expect(body.turns).toEqual([{ n: 1, speaker: "Ana Ruiz", title: "CFO", role: "executive", text: "<b>Sales</b> grew." }]);
    expect(fetchCall).not.toHaveBeenCalled();
    expect(called("transcript_open")[0]).toMatchObject({ p_user: "reader", p_ticker: "ELF", p_year: 2027, p_quarter: 2, p_max_companies: 3, p_max_downloads: 4, p_api_cap: 10 });
  });

  it("downloads once, stores it and settles the credit", async () => {
    database(DOWNLOAD);
    expect((await post()).status).toBe(200);
    expect(fetchCall).toHaveBeenCalledTimes(1);
    expect(called("transcript_finish")).toEqual([
      { p_user: "reader", p_day: "2026-12-24", p_ticker: "ELF", p_year: 2027, p_quarter: 2, p_lease: "lease-1", p_turns: TURNS, p_missing: false },
    ]);
  });

  it.each([
    ["missing", 404, true],
    ["limit", 503, false],
    ["error", 502, false],
  ])("gives the credit back on %s", async (outcome, code, missing) => {
    database(DOWNLOAD);
    fetchCall.mockResolvedValue({ status: outcome });
    const response = await post();
    expect(response.status).toBe(code);
    expect((await response.json()).outcome).toBe(outcome);
    expect(called("transcript_finish")[0]).toMatchObject({ p_turns: null, p_missing: missing });
  });

  it.each(["no_credits", "no_downloads", "cap_reached"])("says %s without asking the provider", async (outcome) => {
    database({ outcome });
    const response = await post();
    expect(response.status).toBe(429);
    expect((await response.json()).outcome).toBe(outcome);
    expect(fetchCall).not.toHaveBeenCalled();
  });

  it("waits for a download under way instead of sending another", async () => {
    vi.useFakeTimers();
    try {
      database({ outcome: "busy" }, { outcome: "busy" }, { outcome: "ready", turns: TURNS });
      const answer = post();
      await vi.advanceTimersByTimeAsync(5_000);
      expect((await answer).status).toBe(200);
      expect(fetchCall).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["the provider is cooling down", () => cooldown.mockResolvedValue({ until: "later" }), "limit"],
    ["the company never had that quarter", () => quarters.mockResolvedValue([]), "missing"],
    ["there is no key", () => vi.stubEnv("ALPHAVANTAGE_API_KEY", ""), "error"],
    ["the quarters could not be read", () => quarters.mockRejectedValue(new Error("down")), "error"],
  ])("sends nothing when %s, and still opens what is stored", async (_, given, outcome) => {
    given();
    expect((await post()).status).toBe(200);
    database({ outcome: "cap_reached" });
    expect((await (await post()).json()).outcome).toBe(outcome);
    expect(called("transcript_open").every((args) => args.p_api_cap === 0)).toBe(true);
    expect(fetchCall).not.toHaveBeenCalled();
  });

  it.each([["7", 7], ["0", 0], ["", 10], ["-1", 10], ["ten", 10]])("takes a ceiling of %j as %i", async (value, cap) => {
    vi.stubEnv("TRANSCRIPTS_DAILY_API_CAP", value);
    await post();
    expect(called("transcript_open")[0].p_api_cap).toBe(cap);
  });

  it("does not hand over a transcript it could not store", async () => {
    rpc.mockImplementation(async (fn: string) => (fn === "transcript_open" ? { data: DOWNLOAD, error: null } : { data: null, error: { message: "down" } }));
    const response = await post();
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("Sales");
    expect(called("transcript_finish")).toHaveLength(2);
  });

  it("does not pass a summary it could not read for one that is not there", async () => {
    summaryRow.error = { message: "down" };
    expect(await (await post()).json()).toMatchObject({ outcome: "ready", summary: null, summaryFailed: true });
  });

  it.each([null, {}, { ticker: "ELF" }, { ticker: "E F", quarter: "2027Q2" }, { ticker: "ELF", quarter: "2027Q5" }, { ticker: ["ELF"], quarter: "2027Q2" }])(
    "refuses %j",
    async (body) => {
      expect((await post(body)).status).toBe(400);
      expect(rpc).not.toHaveBeenCalled();
    }
  );
});

describe("the quarters of a company", () => {
  it("lists eight and spends nothing", async () => {
    const { periods: got } = await (await list()).json();
    expect(got).toHaveLength(8);
    expect(got.slice(0, 2)).toEqual([
      { year: 2027, quarter: 2, ended: "2026-09", reported: "2026-11-04", saved: false, summary: false },
      { year: 2027, quarter: 1, ended: "2026-06", reported: null, saved: true, summary: true },
    ]);
    expect(rpc).not.toHaveBeenCalled();
    expect(fetchCall).not.toHaveBeenCalled();
  });

  it("refuses what is not a ticker", async () => {
    expect((await list("?ticker=%3Cb%3E")).status).toBe(400);
  });
});
