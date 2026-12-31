import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

/** The public pages worth finding in a search. Signing in and settings are not. */
const PAGES = [
  "",
  "/app",
  "/app/dcf-calculator",
  "/app/screener",
  "/app/portfolios",
  "/app/watchlists",
  "/app/earnings",
  "/app/chart-builder",
  "/app/tracks",
  "/signup",
];

const TICKERS = ["AAPL", "MSFT", "GOOGL", "AMZN", "NVDA", "META", "TSLA", "BRK-B"];

// No lastModified: the time of the request is not when a page changed, and a
// date that is always today teaches crawlers to ignore it.
export default function sitemap(): MetadataRoute.Sitemap {
  return [...PAGES, ...TICKERS.map((ticker) => `/symbol/${ticker}`)].map((path) => ({ url: `${SITE_URL}${path}` }));
}
