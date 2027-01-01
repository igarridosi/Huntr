import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import sitemap from "@/app/sitemap";
import { SITE_URL } from "@/lib/site";
import type { StockLookup, StockProfile, StockQuote } from "@/types/stock";
import { isUnknownCompany } from "../ticker";
import { TOOLS, toolMetadata, type ToolId } from "../tools";

const ids = Object.keys(TOOLS) as ToolId[];

describe("each tool in a search result", () => {
  it("covers every tool in the sitemap", () => {
    const listed = sitemap().map(({ url }) => new URL(url).pathname).filter((p) => p.startsWith("/app"));
    expect(ids.map((id) => TOOLS[id].path).sort()).toEqual(listed.sort());
  });

  it("has its own title and description, short enough to be shown whole", () => {
    for (const field of ["title", "description"] as const) {
      expect(new Set(ids.map((id) => TOOLS[id][field])).size).toBe(ids.length);
    }
    for (const id of ids) {
      expect(`${TOOLS[id].title} | Huntr`.length, id).toBeLessThanOrEqual(62);
      expect(TOOLS[id].description.length, id).toBeGreaterThanOrEqual(110);
      expect(TOOLS[id].description.length, id).toBeLessThanOrEqual(160);
    }
  });

  it("names its own address, and keeps the picture when it is shared", () => {
    for (const id of ids) {
      const meta = toolMetadata(id);
      expect(meta.alternates?.canonical).toBe(TOOLS[id].path);
      expect(meta.openGraph).toMatchObject({ url: `${SITE_URL}${TOOLS[id].path}`, images: [`${SITE_URL}/opengraph-image`] });
    }
  });

  it("links to other tools, never to itself", () => {
    for (const id of ids) {
      expect(TOOLS[id].related.length).toBeGreaterThan(0);
      expect(TOOLS[id].related).not.toContain(id);
    }
  });

  it("is wired to its page", () => {
    const app = path.join(process.cwd(), "src/app/(platform)/app");
    for (const id of ids) {
      const folder = id === "dashboard" ? "(insights)" : TOOLS[id].path.replace("/app/", "");
      const layout = fs.readFileSync(path.join(app, folder, "layout.tsx"), "utf8");
      expect(layout).toContain(`toolMetadata("${id}")`);
      expect(layout).toContain(`<ToolAbout tool="${id}" />`);
    }
  });
});

describe("a ticker nobody trades", () => {
  const missing = { status: "missing", data: null } as const;
  const unavailable = { status: "unavailable", data: null } as const;
  const profile = { status: "found", data: { ticker: "ACME" } as StockProfile } as const;
  const quote = { status: "found", data: { ticker: "ACME" } as StockQuote } as const;

  it.each<[string, StockLookup<StockProfile>, StockLookup<StockQuote>, boolean]>([
    ["both reads say so", missing, missing, true],
    ["the source is down", unavailable, unavailable, false],
    ["only one read could answer", missing, unavailable, false],
    ["only the other read could answer", unavailable, missing, false],
    ["it has a price", missing, quote, false],
    ["it has a profile", profile, missing, false],
  ])("%s", (_, p, q, expected) => {
    expect(isUnknownCompany(p, q)).toBe(expected);
  });
});
