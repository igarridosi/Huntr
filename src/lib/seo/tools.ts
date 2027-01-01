import type { Metadata } from "next";
import { ROUTES } from "@/lib/constants";
import { SITE_URL } from "@/lib/site";

/**
 * What each tool says about itself to somebody arriving from a search: the
 * title and description of the result, and the text under the tool (see
 * components/seo/tool-about).
 *
 * Every sentence describes something the page does today, for anyone. A
 * feature that changes or closes has to change here too.
 */
export interface ToolPage {
  path: string;
  /** In the browser tab and the search result, before " | Huntr". */
  title: string;
  description: string;
  /** The name other tools link to it by. */
  name: string;
  about: {
    heading: string;
    intro: string;
    points: ReadonlyArray<{ title: string; text: string }>;
  };
  related: readonly ToolId[];
}

export type ToolId = "dashboard" | "dcf" | "screener" | "portfolios" | "watchlists" | "earnings" | "charts" | "tracks";

export const TOOLS: Record<ToolId, ToolPage> = {
  dashboard: {
    path: ROUTES.APP,
    title: "Stock Market Dashboard: Ideas, News, Fear & Greed",
    description:
      "See what is moving among the largest US companies: top gainers, 52-week highs, unusual volume, buybacks, market news and the Fear & Greed index.",
    name: "Market dashboard",
    about: {
      heading: "A stock market dashboard for finding ideas",
      intro:
        "This page starts from the market and narrows it down to companies worth a closer look. You can read all of it without an account.",
      points: [
        {
          title: "Opportunity Radar",
          text: "Six lists across the largest caps: top gainers and losers, 52-week highs, unusual volume, value with growth, and the companies buying back the most stock.",
        },
        {
          title: "Hunting Ground",
          text: "A map that sets the quality of each business against the price the market asks for it, so cheap and good are not confused with cheap and broken.",
        },
        {
          title: "News and mood",
          text: "Market headlines next to the companies they are about, and a Fear & Greed reading broken down into what is behind it.",
        },
      ],
    },
    related: ["screener", "dcf", "earnings"],
  },
  dcf: {
    path: ROUTES.APP_DCF_CALCULATOR,
    title: "Free DCF Calculator with Monte Carlo & Reverse DCF",
    description:
      "Estimate the intrinsic value of a stock with a two-stage DCF filled in from its financials, a Monte Carlo simulation and a reverse DCF.",
    name: "DCF calculator",
    about: {
      heading: "A DCF calculator that shows its uncertainty",
      intro:
        "A discounted cash flow model estimates what a company is worth from the cash it will produce, brought back to today at the return you ask for. Enter a ticker and the model fills in the revenue, margins, debt, cash and shares from the company's own statements. Every assumption stays yours to change.",
      points: [
        {
          title: "Monte Carlo simulation",
          text: "One fair value looks more certain than it is. The simulation runs the model 2,000 times with the assumptions moved around, and shows the range of values and how often they land above today's price.",
        },
        {
          title: "Reverse DCF",
          text: "The same model read backwards. It takes today's price as the answer and works out the growth or margin the market is already counting on, which you can compare with what the company has delivered.",
        },
        {
          title: "Sensitivity and other models",
          text: "A grid shows how the value changes with the discount rate and the growth rate. An EPS multiple model and a capital allocation model give a second opinion on the same company.",
        },
      ],
    },
    related: ["screener", "charts", "watchlists"],
  },
  screener: {
    path: ROUTES.APP_SCREENER,
    title: "Free Stock Screener for US Stocks: Value & Quality",
    description:
      "Screen US stocks by P/E, FCF yield, margins, ROE, debt, growth, dividends and quality score, or start from a ready-made value or growth strategy.",
    name: "Stock screener",
    about: {
      heading: "A stock screener built on fundamentals",
      intro:
        "Filter US stocks by what the business earns, what it owes and what the market asks for it. Filters combine, and a company with no figure for one of them is left out and counted instead of being guessed.",
      points: [
        {
          title: "Filters that matter to an investor",
          text: "Trailing and forward P/E, price to sales, EV / EBITDA and free cash flow yield; margins and return on equity; debt, growth, dividends and payout; and the distance from the 52-week high.",
        },
        {
          title: "Ready-made strategies",
          text: "Start from a known style, such as cheap on earnings and assets, high returns with modest debt, strong cash flow for the price, or a dividend the earnings can cover, and adjust it from there.",
        },
        {
          title: "Quality score",
          text: "Each company is scored from 0 to 100 on its profitability, financial health and cash generation, so a low price can be read next to the quality of the business.",
        },
      ],
    },
    related: ["dcf", "charts", "dashboard"],
  },
  portfolios: {
    path: ROUTES.APP_PORTFOLIOS,
    title: "Stock Portfolio Tracker with Trading 212 Import",
    description:
      "Track your stocks in one place: profit and loss, allocation by sector and correlation. Import your Trading 212 history to see your real return.",
    name: "Portfolio tracker",
    about: {
      heading: "A portfolio tracker that knows when you bought",
      intro:
        "Keep your positions, cash and transactions together and see how the whole portfolio is doing, in dollars or euros. It needs a free account, because your portfolio is saved to it.",
      points: [
        {
          title: "Trading 212 import",
          text: "Upload the history file Trading 212 lets you export. Your purchases and sales are added with their dates, so the return you see is the one you really had.",
        },
        {
          title: "Allocation and correlation",
          text: "See how much of the portfolio sits in each company and sector, and which holdings tend to move together, where ten names can behave like three.",
        },
        {
          title: "Other ways in",
          text: "Add positions by hand, paste a list as text, or import a file you exported from Huntr before. No broker password is ever asked for.",
        },
      ],
    },
    related: ["watchlists", "dcf", "earnings"],
  },
  watchlists: {
    path: ROUTES.APP_WATCHLISTS,
    title: "Stock Watchlist with Buy Prices and Dip Finder",
    description:
      "Keep the stocks you follow with a buy price and your notes, see how close each one is to it, and spot the dips in companies you already know.",
    name: "Watchlists",
    about: {
      heading: "A watchlist built around your buy price",
      intro:
        "Most watchlists show what a stock did today. This one shows how far each company is from the price at which you decided you would buy it. Anyone can look around; a free account saves your own lists.",
      points: [
        {
          title: "A price and a reason",
          text: "Give every idea a buy price, notes and tags, so that when the price arrives you can read why you wanted it.",
        },
        {
          title: "Dip finder",
          text: "Ranks the companies on your list by how far they have fallen: over a day, a month or a year, or against their moving averages.",
        },
        {
          title: "Tied to your valuation",
          text: "The scenarios you save in the DCF calculator can be used as the value of each idea on the list.",
        },
      ],
    },
    related: ["dcf", "screener", "portfolios"],
  },
  earnings: {
    path: ROUTES.APP_EARNINGS,
    title: "Earnings Calendar: US Companies Reporting This Week",
    description:
      "See which large US companies report earnings this week, before the open or after the close, with EPS and revenue estimates and past results.",
    name: "Earnings calendar",
    about: {
      heading: "An earnings calendar for large US companies",
      intro:
        "The week laid out day by day, with the companies due to report and when. Move forward week by week to prepare for the ones you follow.",
      points: [
        {
          title: "Before or after the market",
          text: "Each day is split between the companies reporting before the open and those reporting after the close.",
        },
        {
          title: "Estimates and history",
          text: "Open a company to see the EPS and revenue analysts expect, and how its past quarters compared with what was expected then.",
        },
        {
          title: "From the date to the business",
          text: "Each company has its own page with its statements, valuation and price history, for the reading that matters before the report.",
        },
      ],
    },
    related: ["dashboard", "charts", "tracks"],
  },
  charts: {
    path: ROUTES.APP_CHART_BUILDER,
    title: "Stock Chart Builder: Compare Company Financials",
    description:
      "Chart revenue, free cash flow, margins, EPS or valuation multiples, compare several companies on one chart and export it as an image.",
    name: "Chart builder",
    about: {
      heading: "Charts of the business as well as the price",
      intro:
        "Put any company's financials on a chart, by quarter or by year, and compare companies side by side. Start from a template or build your own mix of figures.",
      points: [
        {
          title: "About fifty metrics",
          text: "Revenue, profit, cash flow, debt, returns, per-share figures, margins and valuation multiples, each as bars, a line or an area.",
        },
        {
          title: "Templates",
          text: "Revenue of several companies stacked, free cash flow per share against the price, P/E against growth, or where the cash goes between investment, dividends and buybacks.",
        },
        {
          title: "Ready to share",
          text: "Choose the theme and the shape, then export the chart as a PNG image for a post or a report.",
        },
      ],
    },
    related: ["screener", "dcf", "earnings"],
  },
  tracks: {
    path: ROUTES.APP_TRACKS,
    title: "Insider Trading Tracker: SEC Form 4 Buys & Sells",
    description:
      "See which executives and directors are buying or selling their own company's stock, read from SEC Form 4 filings and drawn on the price chart.",
    name: "Insider tracker",
    about: {
      heading: "What insiders do with their own shares",
      intro:
        "Executives, directors and large owners of a US company must report their trades to the SEC on Form 4. Enter a ticker to see the last twelve months of them, read from the filings themselves.",
      points: [
        {
          title: "Buys and sells that mean something",
          text: "A purchase on the open market with the insider's own money says more than shares received as pay or sold to cover a tax bill. They are kept apart here.",
        },
        {
          title: "On the price",
          text: "Open-market trades are placed on the share price, to see whether insiders bought the fall or sold the rise.",
        },
        {
          title: "Line by line",
          text: "Who traded, their position, how many shares, at what price and on which date.",
        },
      ],
    },
    related: ["earnings", "screener", "charts"],
  },
};

/** What a search engine or a shared link shows for a tool's page. */
export function toolMetadata(id: ToolId): Metadata {
  const { path, title, description } = TOOLS[id];
  const full = `${title} | Huntr`;
  return {
    title,
    description,
    alternates: { canonical: path },
    // Spelled out, image included: a page's own openGraph replaces the
    // site's whole, it is not merged with it.
    openGraph: {
      type: "website",
      locale: "en_US",
      siteName: "Huntr",
      url: `${SITE_URL}${path}`,
      title: full,
      description,
      images: [`${SITE_URL}/opengraph-image`],
    },
    twitter: { card: "summary_large_image", title: full, description, images: [`${SITE_URL}/opengraph-image`] },
  };
}
