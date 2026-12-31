import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { SITE_URL } from "../site";

describe("what search engines are told", () => {
  it("uses one address, as it is served", () => {
    expect(SITE_URL).toBe("https://huntrstocks.com");
    expect(robots().sitemap).toBe(`${SITE_URL}/sitemap.xml`);
    for (const { url } of sitemap()) expect(url.startsWith(SITE_URL)).toBe(true);
  });

  it("lists only pages that exist", () => {
    const app = path.join(process.cwd(), "src/app");
    // "(platform)" and the like are folders, not part of the address.
    const routes = (fs.readdirSync(app, { recursive: true }) as string[])
      .filter((file) => path.basename(file) === "page.tsx")
      .map((file) => "/" + path.dirname(file).split(path.sep).filter((part) => part !== "." && !part.startsWith("(")).join("/"));
    for (const { url } of sitemap()) {
      const { pathname } = new URL(url);
      expect(routes).toContain(pathname.replace(/^\/symbol\/.+/, "/symbol/[ticker]"));
    }
  });
});
