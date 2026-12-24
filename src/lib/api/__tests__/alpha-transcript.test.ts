import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const setCachedData = vi.fn();
vi.mock("../cache", () => ({
  getCachedData: vi.fn(async () => null),
  getCachedDataState: vi.fn(async () => ({ status: "miss", data: null, ageMs: null })),
  setCachedData: (...args: unknown[]) => setCachedData(...args),
  withSingleFlight: (_: string, run: () => unknown) => run(),
}));

import { fetchEarningsCallTranscript } from "../alphavantage";
import { paragraphs, toTurns } from "@/lib/transcripts/turns";

const KEY = "SECRETKEY123";
const fetched = vi.fn();
const logged = vi.fn();
const answer = (body: unknown, status = 200) => fetched.mockResolvedValue(new Response(JSON.stringify(body), { status }));
const ask = () => fetchEarningsCallTranscript("acme", { year: 2027, quarter: 2 }, KEY);

beforeEach(() => {
  fetched.mockReset();
  logged.mockReset();
  setCachedData.mockReset();
  vi.stubGlobal("fetch", fetched);
  vi.spyOn(console, "error").mockImplementation(logged);
});
afterEach(() => vi.unstubAllGlobals());

describe("reading a transcript", () => {
  it("reads the list of turns, whole and in order", async () => {
    const long = "We grew. ".repeat(3000).trim();
    answer({
      symbol: "ACME",
      quarter: "2027Q2",
      transcript: [
        { speaker: "Operator", title: "Operator", content: "Welcome to the call.", sentiment: "0.0" },
        { speaker: "Ana Ruiz", title: "CFO", content: long, sentiment: "0.7" },
        { speaker: "Bo Lind", title: "Analyst, Example Bank", content: "Why?", sentiment: "none" },
        { speaker: "", title: "", content: "   " },
        ...Array.from({ length: 300 }, () => ({ speaker: "Cy", title: "", content: "Yes." })),
      ],
    });
    const got = await ask();
    if (got.status !== "found") throw new Error(got.status);
    expect(got.turns).toHaveLength(303);
    expect(got.turns[1]).toEqual({ speaker: "Ana Ruiz", title: "CFO", content: long, sentiment: 0.7 });
    expect(got.turns[2].sentiment).toBeNull();
    expect(toTurns(got.turns).slice(0, 4).map((t) => [t.n, t.role])).toEqual([[1, "operator"], [2, "executive"], [3, "analyst"], [4, "other"]]);
  });

  it("does not take whoever opens the call for the operator", () => {
    const [turn] = toTurns([{ speaker: "Di Sol", title: "Vice President of Investor Relations / Operator", content: "Hi", sentiment: null }]);
    expect(turn.role).toBe("executive");
  });

  it("breaks a long turn into paragraphs without touching a word", () => {
    const text = "We are proud of e.l.f. Beauty and its 36% growth. ".repeat(60).trim();
    const got = paragraphs(text);
    expect(got.length).toBeGreaterThan(3);
    expect(got.join(" ")).toBe(text);
    expect(got.every((p) => p.startsWith("We are") && p.endsWith("growth."))).toBe(true);
    expect(paragraphs("One.\n\nTwo.")).toEqual(["One.", "Two."]);
  });

  it("asks once, for the fiscal quarter", async () => {
    answer({ transcript: [] });
    await ask();
    expect(fetched).toHaveBeenCalledTimes(1);
    const url = new URL(fetched.mock.calls[0][0]);
    expect(url.searchParams.get("symbol")).toBe("ACME");
    expect(url.searchParams.get("quarter")).toBe("2027Q2");
    expect(url.searchParams.has("year")).toBe(false);
  });

  it.each([
    ["missing", { symbol: "ACME", quarter: "2027Q2", transcript: [] }, 200],
    ["limit", { Information: `We have detected your API key as ${KEY} and our standard API rate limit is 25 requests per day.` }, 200],
    ["limit", {}, 429],
    ["error", { "Error Message": "Invalid API call" }, 200],
    ["error", {}, 200],
    ["error", { quarter: "2026Q2", transcript: [{ speaker: "A", title: "", content: "Hi" }] }, 200],
    ["error", {}, 500],
  ])("says %s apart, without asking again", async (status, body, code) => {
    answer(body, code);
    expect(await ask()).toEqual({ status });
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it("leaves the cooldown the rest of the data shares alone, and never logs the key", async () => {
    answer({ Note: `rate limit for ${KEY}` });
    await ask();
    fetched.mockRejectedValue(new Error(`fetch failed: ?apikey=${KEY}`));
    expect(await ask()).toEqual({ status: "error" });
    expect(setCachedData).not.toHaveBeenCalled();
    expect(JSON.stringify(logged.mock.calls)).not.toContain(KEY);
  });
});
