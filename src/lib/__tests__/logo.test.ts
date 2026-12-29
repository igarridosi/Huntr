import { describe, expect, it } from "vitest";
import { GENERIC_LOGO, logoCandidates } from "../logo";

const hosts = (urls: string[]) => urls.map((u) => new URL(u).hostname.replace(/^(www|assets)\./, ""));

describe("where a logo is looked for", () => {
  it("asks Parqet first, then what looks closest to it", () => {
    expect(hosts(logoCandidates("uber", "https://cdn.tickerlogos.com/uber.com"))).toEqual([
      "parqet.com", "cdn.tickerlogos.com", "financialmodelingprep.com", "eodhd.com", "allinvestview.com",
    ]);
    expect(logoCandidates("uber")[0]).toContain("/UBER?");
  });

  it("leaves the generic icon for last, also when the profile brings it", () => {
    for (const own of [undefined, GENERIC_LOGO]) {
      const urls = logoCandidates("ELF", own);
      expect(hosts(urls)).toEqual(["parqet.com", "financialmodelingprep.com", "eodhd.com", "allinvestview.com"]);
      expect(urls.at(-1)).toBe(GENERIC_LOGO);
    }
  });

  it("skips an icon that cannot be read until nothing better is left", () => {
    expect(hosts(logoCandidates("BRK-B", "https://cdn.tickerlogos.com/berkshirehathaway.com"))).toEqual([
      "parqet.com", "financialmodelingprep.com", "eodhd.com", "cdn.tickerlogos.com", "allinvestview.com",
    ]);
  });
});
