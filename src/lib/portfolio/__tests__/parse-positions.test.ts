import { describe, expect, it } from "vitest";
import { amountText, parseAmount, parsePositions } from "../parse-positions";

const one = (line: string) => {
  const { positions, errors } = parsePositions(line);
  return positions[0] ? [positions[0].ticker, positions[0].shares, positions[0].price] : errors[0]?.reason;
};

describe("reading one line", () => {
  it.each([
    ["commas", "NVDA,2.5,123.69", ["NVDA", 2.5, 123.69]],
    ["semicolons", "NVDA;2.5;123.69", ["NVDA", 2.5, 123.69]],
    ["tabs, as pasted from Excel", "NVDA\t2.5\t123.69", ["NVDA", 2.5, 123.69]],
    ["spaces around and lower case", "  nvda , 2.5 , 123.69 ", ["NVDA", 2.5, 123.69]],
    ["quoted values", '"NVDA","2.5","123.69"', ["NVDA", 2.5, 123.69]],
    ["empty columns at the end", "NVDA,2.5,123.69,,", ["NVDA", 2.5, 123.69]],
    ["decimal commas with semicolons", "NVDA;2,5;123,69", ["NVDA", 2.5, 123.69]],
    ["decimal commas with tabs", "NVDA\t2,5\t123,69", ["NVDA", 2.5, 123.69]],
    ["three decimals between commas", "NVDA,1.234,150", ["NVDA", 1.234, 150]],
    ["thousands and decimals", "NVDA;1.000;1.234,56", ["NVDA", 1000, 1234.56]],
    ["thousands the English way", "NVDA\t1,000\t1,234.56", ["NVDA", 1000, 1234.56]],
    ["thousands with a space", "NVDA;10;1 234,56 Kč", ["NVDA", 10, 1234.56]],
    ["a fraction below one", "NVDA;0,125;150", ["NVDA", 0.125, 150]],
    ["a decimal comma settled by the other number", "NVDA;1,234;150,25", ["NVDA", 1.234, 150.25]],
    ["an exchange suffix", "asml.as;1;600", ["ASML.AS", 1, 600]],
  ])("%s", (_what, line, expected) => {
    expect(one(line)).toEqual(expected);
  });

  it.each([
    ["$123.69", "USD"],
    ["US$123.69", "USD"],
    ["€123.69", "EUR"],
    ["123.69 EUR", "EUR"],
    ["£123.69", "GBP"],
    ["123.69 Kč", "CZK"],
  ])("takes the currency off %s and remembers it", (price, currency) => {
    expect(parsePositions(`NVDA,1,${price}`).positions[0]).toMatchObject({ price: 123.69, currency });
  });
});

describe("lines that are not guessed at", () => {
  it.each([
    ["decimal commas between commas", "NVDA,2,5,123,69", /Too many commas/],
    ["one decimal comma between commas", "NVDA,2.5,123,69", /Too many commas/],
    ["1,234 with nothing to settle it", "NVDA;1,234;150", /“1,234” can be read in two ways/],
    ["1.234 with nothing to settle it", "NVDA\t10\t1.234", /“1.234” can be read in two ways/],
    ["numbers that disagree on the decimal mark", "NVDA;1.234,5;1,234.5;", null],
    ["too few values", "NVDA,2.5", /Expected a symbol/],
    ["no separator", "NVDA 2.5 123.69", /Expected a symbol/],
    ["too many columns", "NVDA\tNVIDIA\t2\t123.69", /Expected 3 values, found 4/],
    ["no symbol", ",2,3", /symbol is missing/],
    ["a symbol that is not one", "NV DA!;2;3", /not a valid symbol/],
    ["zero shares", "NVDA,0,3", /shares must be/],
    ["negative shares", "NVDA,-2,3", /shares must be/],
    ["a zero price", "NVDA,2,0", /price must be/],
    ["a price that is text", "NVDA,2,abc", /price must be/],
    ["infinity", "NVDA,Infinity,3", /shares must be/],
    ["a number too big to hold", `NVDA,${"9".repeat(400)},3`, /shares must be/],
    ["pence", "VOD.L,10,750 GBp", /pence/],
    ["GBX", "VOD.L,10,750GBX", /pence/],
  ])("%s", (_what, line, reason) => {
    if (reason) expect(one(line)).toMatch(reason);
    else expect(one(line)).toEqual(["NVDA", 1234.5, 1234.5]);
  });

  it("keeps what it could read, and leaves the unclear number empty", () => {
    expect(parsePositions("NVDA;1,234;150").errors).toEqual([
      { line: 1, text: "NVDA;1,234;150", reason: expect.any(String), ticker: "NVDA", shares: "", price: "150" },
    ]);
  });
});

describe("reading the whole text", () => {
  it.each(["Ticker,Shares,Avg Cost", "símbolo;acciones;precio medio", "Symbol\tQuantity\tAverage price", "\uFEFFTicker,Shares,Price"])(
    "skips the header %j",
    (header) => {
      const { positions, errors } = parsePositions(`${header}\nNVDA\t1\t2`);
      expect([positions.length, errors.length]).toEqual([1, 0]);
    }
  );

  it("does not take a first line it cannot read for a header", () => {
    expect(parsePositions("NVDA,two,three\nAAPL,1,2").errors).toHaveLength(1);
  });

  it("does not take a company for a header", () => {
    expect(parsePositions("COST,1,900").positions[0].ticker).toBe("COST");
    expect(parsePositions("COST,,").errors).toHaveLength(1);
  });

  it("skips empty lines and counts them", () => {
    const { positions, errors } = parsePositions("\r\nNVDA,1,2\r\n\r\n,,\r\nbad\r\n");
    expect(positions[0].lines).toEqual([2]);
    expect(errors[0].line).toBe(5);
  });

  it("adds up a repeated symbol at the weighted average price", () => {
    const { positions } = parsePositions("NVDA,1,100\nAAPL,1,5\nnvda,3,200");
    expect(positions).toEqual([
      { lines: [1, 3], ticker: "NVDA", shares: 4, price: 175 },
      { lines: [2], ticker: "AAPL", shares: 1, price: 5 },
    ]);
  });

  it("does not average prices in two currencies", () => {
    const { positions, errors } = parsePositions("NVDA,1,$100\nNVDA,1,€100");
    expect(positions[0].shares).toBe(1);
    expect(errors[0].reason).toMatch(/another currency/);
  });

  it("finds nothing in an empty text", () => {
    expect(parsePositions(" \n\n")).toEqual({ positions: [], errors: [] });
  });
});

describe("amounts typed in the preview", () => {
  it.each([["2.5", 2.5], [" 10 ", 10], [".5", 0.5], ["2,5", null], ["0", null], ["-1", null], ["", null], ["1e999", null], ["abc", null]])(
    "%j is %s",
    (text, value) => expect(parseAmount(text)).toBe(value)
  );

  it("reads back what it writes, without floating-point noise", () => {
    expect(amountText(0.1 + 0.2)).toBe("0.3");
    expect(parseAmount(amountText(1e-7))).toBe(1e-7);
  });
});
