/**
 * Daily closes from a date on, with their currency (portfolio evolution)
 * ══════════════════════════════════════════════════════════════════════════════
 *
 *   GET /api/market/closes?symbols=ASML,EURUSD=X&from=2026-01-01
 *
 * The answer starts on the first of that month, so that the requests of one
 * month share their cache. A symbol that could not be read has no closes: the
 * page says which ones.
 */

import { NextRequest, NextResponse } from "next/server";
import { getClosesSince, type ClosesSince } from "@/lib/api/yahoo";
import { MAX_CLOSES_SYMBOLS } from "@/lib/portfolio/prices";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const SYMBOL_RE = /^([A-Z0-9.\-^]{1,12}|[A-Z]{6}=X)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CONCURRENCY = 8;
const EARLIEST = "2000-01-01";

export async function GET(req: NextRequest) {
  const symbols = [...new Set((req.nextUrl.searchParams.get("symbols") ?? "").split(",").filter(Boolean))];
  const from = req.nextUrl.searchParams.get("from") ?? "";
  const today = new Date().toISOString().slice(0, 10);
  if (
    symbols.length === 0 || symbols.length > MAX_CLOSES_SYMBOLS || !symbols.every((s) => SYMBOL_RE.test(s)) ||
    !DATE_RE.test(from) || Number.isNaN(Date.parse(from)) || from < EARLIEST || from >= today
  ) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const month = `${from.slice(0, 7)}-01`;
  const closes: Record<string, ClosesSince> = {};
  const queue = symbols.values();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (const symbol of queue) closes[symbol] = (await getClosesSince(symbol, month).catch(() => null)) ?? { currency: null, closes: [] };
    })
  );
  return NextResponse.json(closes);
}
