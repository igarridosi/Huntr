import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const getFxRate = vi.fn();
vi.mock("@/lib/api/yahoo", () => ({ getFxRate: (from: string, to: string) => getFxRate(from, to) }));

import { GET } from "../route";

const get = (query: string) => GET(new NextRequest(`http://localhost/api/market/fx${query}`));

beforeEach(() => {
  getFxRate.mockReset();
});

describe("GET /api/market/fx", () => {
  it.each(["", "?from=EUR", "?from=EUR&to=GBp", "?from=GBX&to=USD", "?from=ZAc&to=USD", "?from=eur&to=usd", "?from=EUR&to=USDX"])(
    "refuses %j without asking for a rate",
    async (query) => {
      expect((await get(query)).status).toBe(400);
      expect(getFxRate).not.toHaveBeenCalled();
    }
  );

  it("answers with the rate", async () => {
    getFxRate.mockResolvedValue(1.14);
    expect(await (await get("?from=EUR&to=USD")).json()).toEqual({ rate: 1.14 });
    expect(getFxRate).toHaveBeenCalledWith("EUR", "USD");
  });

  it("is a failure, not a 1, when there is no rate", async () => {
    getFxRate.mockResolvedValue(null);
    expect((await get("?from=EUR&to=USD")).status).toBe(502);
    getFxRate.mockRejectedValue(new Error("down"));
    expect((await get("?from=EUR&to=USD")).status).toBe(502);
  });
});
