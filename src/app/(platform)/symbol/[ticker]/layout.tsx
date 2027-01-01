import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import TickerClientLayout from "./client-layout";
import { lookupStockProfile, lookupStockQuote } from "@/lib/api";
import { isUnknownCompany } from "@/lib/seo/ticker";
import { SITE_URL } from "@/lib/site";
import type { StockLookup } from "@/types/stock";

const unavailable = (): StockLookup<never> => ({ status: "unavailable", data: null });

/** The company, read once for both the metadata and the page; null if there is no such one. */
const getTickerData = cache(async (ticker: string) => {
  const [profileLookup, quoteLookup] = await Promise.all([
    lookupStockProfile(ticker).catch(unavailable),
    lookupStockQuote(ticker).catch(unavailable),
  ]);
  if (isUnknownCompany(profileLookup, quoteLookup)) return null;

  const profile = profileLookup.data;
  const quote = quoteLookup.data;

  return {
    profile,
    quote,
    ticker,
    name: profile?.name || ticker,
    price: quote?.price || 0,
    currency: profile?.currency || "USD",
    exchange: profile?.exchange || "NASDAQ",
    change: quote?.day_change || 0,
    // The quote holds a fraction; the title and the schema print a percentage.
    changePercent: (quote?.day_change_percent || 0) * 100,
    marketCap: quote?.market_cap || 0,
    peRatio: quote?.pe_ratio || 0,
  };
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ ticker: string }>;
}): Promise<Metadata> {
  const resolvedParams = await params;
  const ticker = (resolvedParams.ticker ?? "").toUpperCase();
  const tickerData = await getTickerData(ticker);
  if (!tickerData) return { title: "Page not found", robots: { index: false } };

  const formatPrice = (val: number) => val.toFixed(2);
  const formatChange = (val: number) => (val > 0 ? `+${val.toFixed(2)}` : val.toFixed(2));

  // Without a quote (the source is down) there is no price to announce; it
  // used to say $0.00.
  const priced = tickerData.price > 0;
  const quoted = priced ? `Current quote for ${tickerData.name} (${ticker}) is $${formatPrice(tickerData.price)}. ` : "";
  const pe = tickerData.peRatio > 0 ? ` (P/E ${tickerData.peRatio.toFixed(1)})` : "";

  return {
    title: priced
      ? `${tickerData.name} (${ticker}) | $${formatPrice(tickerData.price)} (${formatChange(tickerData.changePercent)}%)`
      : `${tickerData.name} (${ticker}) Stock Analysis`,
    description: `${quoted}View deep financial metrics${pe}, real-time charts, and calculate fair value on Huntr.`,
    alternates: {
      canonical: `${SITE_URL}/symbol/${ticker}`,
    },
    openGraph: {
      title: `${tickerData.name} (${ticker}) Stock Price & Fundamental Analysis | Huntr`,
      description: `Analyze ${tickerData.name} like a pro value investor. Access institutional-grade metrics, DCF valuations, and multi-chart views.`,
      url: `${SITE_URL}/symbol/${ticker}`,
      type: "website",
    },
    twitter: {
      card: "summary",
      title: `${tickerData.name} (${ticker}) Key Metrics & Valuation`,
      description: `Find out the true value of ${tickerData.name} using our advanced DCF models and real-time fundamentals.`,
    },
  };
}

export default async function TickerLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ ticker: string }>;
}) {
  const resolvedParams = await params;
  const ticker = (resolvedParams.ticker ?? "").toUpperCase();
  const quoteData = await getTickerData(ticker);
  // A real 404: an invented ticker used to answer 200 with "ZZZZ Corp" at
  // $0.00, which a search engine can index, one page per typo.
  if (!quoteData) notFound();

  // Financial Data Schema JSON-LD Construction (Using Dataset to avoid validation errors)
  const financialQuoteSchema = {
    "@context": "https://schema.org",
    "@type": "Dataset",
    "name": `${quoteData.name} (${quoteData.ticker}) Financial Data`,
    "description": `Real-time financial quote and valuation metrics for ${quoteData.name} (${quoteData.ticker}).`,
    "url": `${SITE_URL}/symbol/${quoteData.ticker}`,
    "keywords": [quoteData.ticker, "Stock Price", quoteData.exchange, "Financial Data"],
    "creator": {
      "@type": "Organization",
      "name": "Huntr"
    },
    "variableMeasured": [
      {
        "@type": "PropertyValue",
        "name": "Price",
        "value": quoteData.price,
        "unitText": quoteData.currency
      },
      {
        "@type": "PropertyValue",
        "name": "Price Change",
        "value": quoteData.change,
        "unitText": quoteData.currency
      },
      {
        "@type": "PropertyValue",
        "name": "Percent Change",
        "value": quoteData.changePercent,
        "unitText": "%"
      },
      {
        "@type": "PropertyValue",
        "name": "Market Cap",
        "value": quoteData.marketCap,
        "unitText": quoteData.currency
      },
      {
        "@type": "PropertyValue",
        "name": "P/E Ratio",
        "value": quoteData.peRatio,
        "measurementTechnique": "Financial Ratio"
      }
    ]
  };

  return (
    <>
      {/* Plain <script>, not next/script: that component manages the tag on the
          client and drops `type` during SSR, so the attribute differed between
          server and client and broke hydration. JSON-LD is inert data anyway —
          it never needs the loading strategies next/script exists for. */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(financialQuoteSchema) }}
      />
      
      {/* The profile and quote were fetched above anyway; handing them to
          the client seeds React Query so the header renders on the server
          and the price (the page's LCP) is in the first HTML. */}
      <TickerClientLayout
        initialProfile={quoteData.profile}
        initialQuote={quoteData.quote}
      >
        {children}
      </TickerClientLayout>
    </>
  );
}
