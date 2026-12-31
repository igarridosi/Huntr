import { Metadata } from "next";
import TickerClientLayout from "./client-layout";
import { getStockProfile, getStockQuote } from "@/lib/api";
import { SITE_URL } from "@/lib/site";

// Proxy function to get real API data
async function getTickerData(ticker: string) {
  const [profile, quote] = await Promise.all([
    getStockProfile(ticker).catch(() => null),
    getStockQuote(ticker).catch(() => null),
  ]);

  return {
    profile,
    quote,
    ticker,
    name: profile?.name || `${ticker} Corp`,
    price: quote?.price || 0,
    currency: profile?.currency || "USD",
    exchange: profile?.exchange || "NASDAQ",
    change: quote?.day_change || 0,
    changePercent: quote?.day_change_percent || 0,
    marketCap: quote?.market_cap || 0,
    peRatio: quote?.pe_ratio || 0,
    updatedAt: new Date().toISOString(),
  };
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ ticker: string }>;
}): Promise<Metadata> {
  const resolvedParams = await params;
  const ticker = (resolvedParams.ticker ?? "").toUpperCase();
  const tickerData = await getTickerData(ticker);

  const formatPrice = (val: number) => val.toFixed(2);
  const formatChange = (val: number) => (val > 0 ? `+${val.toFixed(2)}` : val.toFixed(2));

  return {
    title: `${tickerData.name} (${ticker}) | $${formatPrice(tickerData.price)} (${formatChange(tickerData.changePercent)}%)`,
    description: `Current quote for ${tickerData.name} (${ticker}) is $${formatPrice(tickerData.price)}. View deep financial metrics (P/E ${tickerData.peRatio}), real-time charts, and calculate fair value on Huntr.`,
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
