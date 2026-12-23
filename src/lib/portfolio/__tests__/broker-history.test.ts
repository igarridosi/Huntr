import { describe, expect, it } from "vitest";
import type { Portfolio } from "@/types/portfolio";
import { isBrokerHistory, readBrokerHistory } from "../broker-history";
import { mergeHistory } from "../merge-history";

const HEADER =
  "Action,Time,ISIN,Ticker,Name,ID,No. of shares,Price / share,Currency (Price / share),Exchange rate,Result,Currency (Result),Total,Currency (Total),Notes";
const file = (...rows: string[]) => [HEADER, ...rows].join("\n");
const ACME = "US0000000001";
const BOLT = "GB0000000002";

const BUY = `Market buy,2025-03-03 10:00:00,${ACME},ACM,Acme,1,2,100,USD,1.1,,,181.99,EUR,`;
const SPLIT = [
  `Stock split close,2025-06-02 08:00:00,${ACME},ACM,Acme,2,3,150,USD,1.1,0,EUR,400,EUR,`,
  `Stock split open,2025-06-02 08:00:00,${ACME},ACM,Acme,3,30,15,USD,1.1,,,400,EUR,`,
];
const SELL = `Limit sell,2025-07-01 10:00:00,${ACME},0AC,Acme,4,5,20,USD,1.1,12.5,EUR,90,EUR,`;
const history = (...rows: string[]) => readBrokerHistory([file(...rows)])!;

describe("reading a broker's files", () => {
  it("finds the columns by name, wherever they are and whatever the time is called", () => {
    const other = `ID,Total,Currency (Total),Action,Time (UTC),Record Date,ISIN,Ticker,Name,No. of shares,Price / share,Currency (Price / share)
9,-50,USD,Stop limit buy,2026-01-02 09:30:00+00:00,,${BOLT},BLT,"Bolt, Inc.",1,50,USD`;
    const read = readBrokerHistory([file(BUY), other])!;
    expect(read.trades).toMatchObject([
      { id: "1", isin: ACME, side: "buy", shares: 2, total: 181.99, totalCurrency: "EUR", executedAt: "2025-03-03T10:00:00.000Z" },
      { id: "9", isin: BOLT, name: "Bolt, Inc.", total: 50, totalCurrency: "USD", executedAt: "2026-01-02T09:30:00.000Z" },
    ]);
    expect(read).toMatchObject({ from: "2025-03-03", to: "2026-01-02", problems: [] });
  });

  it("reads pence as pounds", () => {
    const [trade] = history(`Market buy,2025-03-03 10:00:00,${BOLT},BLT,Bolt,1,10,250,GBX,85,,,2500,GBX,`).trades;
    expect(trade).toMatchObject({ price: 2.5, priceCurrency: "GBP", total: 25, totalCurrency: "GBP" });
  });

  it("counts a repeated operation once", () => {
    const read = readBrokerHistory([file(BUY, SELL), file(BUY)])!;
    expect(read.trades).toHaveLength(2);
    expect(read.repeated).toBe(1);
  });

  it("tells deposits, withdrawals, dividends and fees from trades, and never keeps the notes", () => {
    const read = history(
      BUY,
      'Deposit,2025-01-02 10:00:00,,,,5,,,,,,,100,EUR,"secret note\nIBAN XX00, secret"',
      "Withdrawal,2025-08-01 10:00:00,,,,6,,,,,,,-20,EUR,secret",
      `Dividend (Dividend),2025-04-01 10:00:00,${ACME},ACM,Acme,,2,0.1,USD,,,,0.2,EUR,`,
      `ADR Fee,2025-04-01 10:00:00,${ACME},ACM,Acme,7,2,-0.02,USD,,,,-0.04,USD,`
    );
    expect(read).toMatchObject({ deposits: 1, withdrawals: 1, hasDividends: true, from: "2025-01-02", problems: [] });
    expect(read.trades).toHaveLength(1);
    expect(JSON.stringify(read)).not.toMatch(/secret|IBAN/);
  });

  it("takes shares given away as bought for nothing", () => {
    expect(history(`Custom stock distribution,2025-03-03 10:00:00,${ACME},ACMW,Acme Warrant,1,2,0E-10,USD,,,,0.00,EUR,`).trades).toMatchObject([
      { side: "buy", shares: 2, price: 0, total: 0 },
    ]);
  });

  it("reads a split as a ratio, not as two operations", () => {
    const read = history(BUY, ...SPLIT);
    expect(read.trades).toHaveLength(1);
    expect(read.splits).toMatchObject([{ id: "3", isin: ACME, ratio: 10 }]);
  });

  it("reports what it cannot read instead of skipping it", () => {
    expect(history(SPLIT[0]).problems).toHaveLength(1);
    expect(history(`Spin-off,2025-03-03 10:00:00,${ACME},ACM,Acme,1,2,3,USD,,,,6,EUR,`).problems).toHaveLength(1);
  });

  it("is not Huntr's own export", () => {
    expect(isBrokerHistory("Ticker,Shares,Avg Cost,Added At,Notes\nAAPL,1,2,,")).toBe(false);
    expect(isBrokerHistory(file(BUY))).toBe(true);
    expect(readBrokerHistory([file(BUY), "Ticker,Shares\nAAPL,1"])).toBeNull();
  });
});

describe("a history put into a portfolio", () => {
  const position = (ticker: string, shares: number) => ({ ticker, shares, avg_cost: 7, added_at: "2026-01-01", notes: "mine" });
  const portfolio = (...positions: Portfolio["positions"]): Portfolio => ({
    id: "p", name: "Old one", positions, transaction_history: [], created_at: "2024-01-01", realized_gain_loss: 5,
  });
  const tickers = { [ACME]: "ACME", [BOLT]: "BOLT.L" };

  it("works the opening shares back from today's, and leaves the positions alone", () => {
    // Bought 2 (20 after the split), sold 5, holds 25: 10 were there before.
    const before = portfolio(position("ACME", 25), position("KO", 3));
    const { portfolio: after, opening, impossible } = mergeHistory(before, history(BUY, ...SPLIT, SELL), tickers);
    expect(impossible).toEqual([]);
    expect(after.positions).toEqual(before.positions);
    expect(opening).toEqual([
      { ticker: "ACME", shares: 10, date: "2025-03-03" },
      { ticker: "KO", shares: 3, date: "2025-03-03" },
    ]);
    expect(after.transaction_history).toMatchObject([
      { ticker: "ACME", side: "buy", shares: 20, price: 10, total: 181.99 },
      { ticker: "ACME", side: "sell", shares: 5, price: 20, realized_gain_loss: 12.5, realized_currency: "EUR" },
    ]);
  });

  it("gives the same result the second time, and in any order", () => {
    const start = portfolio(position("ACME", 25));
    const whole = mergeHistory(start, history(BUY, ...SPLIT, SELL), tickers).portfolio;
    const again = mergeHistory(whole, history(BUY, ...SPLIT, SELL), tickers);
    expect(again.portfolio).toEqual(whole);
    expect(again).toMatchObject({ added: 0, known: 2, changed: [] });
    const lateFirst = mergeHistory(start, history(...SPLIT, SELL), tickers).portfolio;
    expect(mergeHistory(lateFirst, history(BUY), tickers).portfolio).toEqual(whole);
  });

  it("adjusts what was saved before when the split comes in a later file", () => {
    const saved = mergeHistory(portfolio(position("ACME", 7)), history(BUY), tickers).portfolio;
    const splitLast = mergeHistory({ ...saved, positions: [position("ACME", 70)] }, history(...SPLIT), tickers);
    expect(splitLast).toMatchObject({ opening: [{ ticker: "ACME", shares: 50 }], changed: [] });
    expect(splitLast.portfolio.transaction_history).toMatchObject([{ shares: 20, price: 10 }]);
  });

  it("does not import when a company would have started below zero", () => {
    const before = portfolio(position("ACME", 1));
    const out = mergeHistory(before, history(BUY), tickers);
    expect(out.impossible).toEqual([{ ticker: "ACME", shares: -1 }]);
    expect(out.portfolio).toBe(before);
  });

  it("warns when the positions are behind the file", () => {
    const first = mergeHistory(portfolio(position("ACME", 30)), history(BUY), tickers).portfolio;
    expect(mergeHistory(first, history(BUY, SELL), tickers).changed).toEqual(["ACME"]);
  });

  it("counts once an operation that had been entered by hand", () => {
    const manual = { id: "m", ticker: "ACME", side: "sell" as const, shares: 5, price: 20, executed_at: "2025-07-01T00:00:00.000Z", realized_gain_loss: 4 };
    const other = { ...manual, id: "n", ticker: "KO", shares: 1 };
    const before = { ...portfolio(position("ACME", 25)), transaction_history: [manual, other] };
    const out = mergeHistory(before, history(SELL), tickers);
    expect(out).toMatchObject({ replaced: 1, kept: 1, added: 1 });
    expect(out.portfolio.transaction_history.map((t) => t.id).sort()).toEqual(["import-4", "n"]);
    expect(out.portfolio.realized_gain_loss).toBe(1);
  });

  it("keeps a company without a ticker under its ISIN, and remembers the ones chosen", () => {
    const out = mergeHistory(portfolio(), history(BUY.replace("Market buy", "Market sell")), { [ACME]: null });
    expect(out.portfolio.transaction_history[0].ticker).toBe(ACME);
    const chosen = mergeHistory(out.portfolio, history(BUY.replace("Market buy", "Market sell")), tickers).portfolio;
    expect(chosen.isin_tickers).toEqual({ [ACME]: "ACME" , [BOLT]: "BOLT.L" });
    expect(chosen.transaction_history[0].ticker).toBe("ACME");
    expect(chosen.opening_positions).toEqual([{ ticker: "ACME", shares: 2, date: "2025-03-03" }]);
  });
});
