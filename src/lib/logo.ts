export const TICKER_LOGOS_CDN = "https://cdn.tickerlogos.com";
export const TICKER_LOGOS_ATTRIBUTION_URL =
  "https://www.allinvestview.com/tools/ticker-logos/";

/** What a profile without a website carries as its logo: nobody's mark. */
export const GENERIC_LOGO = "https://www.allinvestview.com/favicon.ico";

/** Their icon on the ticker logos CDN is dark lettering on nothing, lost on a dark page. */
const UNREADABLE_ON_CDN = new Set(["BRK-A", "BRK-B", "BRK.A", "BRK.B"]);

/**
 * Where to look for a logo, best first. Parqet has the set the product is
 * drawn around, but some days it refuses every request (403) for hours, so
 * what follows is what looks closest to it:
 *   the profile's own logo   square icons, by the company's website
 *   FMP                      nearly every symbol, often without a background
 *   eodhd                    wide wordmarks, tiny in a square tile
 */
export function logoCandidates(ticker: string, own?: string, fallback: string = GENERIC_LOGO): string[] {
  const symbol = ticker.toUpperCase();
  const encoded = encodeURIComponent(symbol);
  const isOwnGood = own && own !== GENERIC_LOGO && own !== fallback && !UNREADABLE_ON_CDN.has(symbol);
  const list = [
    `https://assets.parqet.com/logos/symbol/${encoded}?format=png`,
    isOwnGood ? own : undefined,
    `https://financialmodelingprep.com/image-stock/${encoded}.png`,
    `https://eodhd.com/img/logos/US/${encoded}.png`,
    own,
    fallback,
  ];
  return [...new Set(list.filter((url): url is string => !!url))];
}

/**
 * Extract a clean domain from a website value.
 * Accepts values like:
 *   - https://www.apple.com
 *   - apple.com
 *   - www.apple.com
 */
export function extractDomainFromWebsite(
  website: string | null | undefined
): string | null {
  if (!website) return null;

  const trimmed = website.trim();
  if (!trimmed) return null;

  try {
    const withProtocol = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
    const hostname = new URL(withProtocol).hostname.toLowerCase();
    return hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * Build logo URL using AllInvestView's free ticker logos CDN.
 * Falls back to AllInvestView favicon when no domain is available.
 */
export function buildTickerLogoUrl(website: string | null | undefined): string {
  const domain = extractDomainFromWebsite(website);
  if (domain) {
    return `${TICKER_LOGOS_CDN}/${domain}`;
  }
  return GENERIC_LOGO;
}

/**
 * Normalize website value to a full URL for UI links.
 */
export function normalizeWebsiteUrl(
  website: string | null | undefined
): string {
  const domain = extractDomainFromWebsite(website);
  return domain ? `https://${domain}` : "";
}
