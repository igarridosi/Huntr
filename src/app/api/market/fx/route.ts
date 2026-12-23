/**
 * Today's exchange rate for one currency pair (portfolio import)
 * ══════════════════════════════════════════════════════════════════════════════
 *
 *   GET /api/market/fx?from=EUR&to=USD  →  { "rate": 1.14 }
 *
 * A route handler rather than a Server Action for the reason given in
 * ../buyback-strength/route.ts: the browser runs actions one at a time.
 *
 * Codes are taken as written. `getFxRate` upper-cases them, so pence (GBp)
 * would come back as pounds, a hundred times too much: whole currencies only.
 */

import { NextRequest, NextResponse } from "next/server";
import { getFxRate } from "@/lib/api/yahoo";
import { rateCurrency } from "@/lib/portfolio/import-lookup";

export const dynamic = "force-dynamic";

const isWhole = (code: string) => rateCurrency(code)?.units === 1;

export async function GET(req: NextRequest) {
  const from = req.nextUrl.searchParams.get("from") ?? "";
  const to = req.nextUrl.searchParams.get("to") ?? "";
  if (!isWhole(from) || !isWhole(to)) {
    return NextResponse.json({ error: "Invalid currency" }, { status: 400 });
  }
  const rate = await getFxRate(from, to).catch(() => null);
  if (rate === null) return NextResponse.json({ error: "No rate" }, { status: 502 });
  return NextResponse.json({ rate });
}
