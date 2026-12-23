import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { searchIsin, getClosesSince } = vi.hoisted(() => ({ searchIsin: vi.fn(), getClosesSince: vi.fn() }));
vi.mock("@/lib/api/yahoo", () => ({ searchIsin, getClosesSince }));

import { GET as isin } from "../route";
import { GET as closes } from "../../closes/route";

const request = (path: string) => new NextRequest(`http://localhost${path}`);

beforeEach(() => {
  searchIsin.mockReset();
  getClosesSince.mockReset();
});

describe("GET /api/market/isin", () => {
  it.each(["", "?isins=", "?isins=AAPL", "?isins=US0000000001,x"])("refuses %j", async (query) => {
    expect((await isin(request(`/api/market/isin${query}`))).status).toBe(400);
    expect(searchIsin).not.toHaveBeenCalled();
  });
  it("answers with the listings it can use, and an empty list for none", async () => {
    searchIsin.mockImplementation(async (id: string) => (id === "US0000000001" ? [{ symbol: "A B", name: "?" }, { symbol: "ACM", name: "Acme" }] : []));
    expect(await (await isin(request("/api/market/isin?isins=US0000000001,US0000000002"))).json()).toEqual({
      US0000000001: [{ symbol: "ACM", name: "Acme" }],
      US0000000002: [],
    });
  });
  it("fails as a whole when one could not be asked about", async () => {
    searchIsin.mockImplementation(async (id: string) => (id === "US0000000001" ? null : []));
    expect((await isin(request("/api/market/isin?isins=US0000000001,US0000000002"))).status).toBe(502);
  });
});

describe("GET /api/market/closes", () => {
  it.each(["", "?symbols=AAPL", "?symbols=AAPL&from=yesterday", "?symbols=AAPL&from=1990-01-01", "?symbols=AAPL&from=2999-01-01", "?symbols=A/B&from=2025-01-01"])(
    "refuses %j",
    async (query) => {
      expect((await closes(request(`/api/market/closes${query}`))).status).toBe(400);
      expect(getClosesSince).not.toHaveBeenCalled();
    }
  );
  it("starts on the first of the month, and leaves a failed symbol empty", async () => {
    const data = { currency: "USD", closes: [{ date: "2025-01-02", close: 1 }] };
    getClosesSince.mockImplementation(async (symbol: string) => (symbol === "DOWN" ? null : data));
    const res = await closes(request("/api/market/closes?symbols=ACM,EURUSD%3DX,DOWN&from=2025-01-20"));
    expect(await res.json()).toEqual({ ACM: data, "EURUSD=X": data, DOWN: { currency: null, closes: [] } });
    expect(getClosesSince).toHaveBeenCalledWith("EURUSD=X", "2025-01-01");
  });
});
