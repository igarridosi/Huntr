"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

/** Where a path belongs: a company's tabs are one place, everything else is its own. */
function placeOf(pathname: string): string {
  const [, section, ticker] = pathname.split("/");
  return section === "symbol" && ticker ? `/symbol/${ticker.toUpperCase()}` : pathname;
}

/**
 * Opens every new page at its top.
 *
 * Next leaves the scroll alone when the new content already shows on screen,
 * and a ticker's content starts well below its header: opened from a page
 * scrolled a little, it kept that scroll and the header was out of sight.
 * Back and forward are left to the browser, which returns to where the
 * reader was, and so is moving between one company's tabs.
 */
export function useScrollTopOnNavigation(pathname: string) {
  const previous = useRef(pathname);
  const returningTo = useRef<string | null>(null);

  useEffect(() => {
    const onPopState = () => {
      returningTo.current = window.location.pathname;
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useLayoutEffect(() => {
    if (previous.current === pathname) return;
    const moved = placeOf(previous.current) !== placeOf(pathname);
    const returning = returningTo.current === pathname;
    previous.current = pathname;
    returningTo.current = null;
    if (moved && !returning && !window.location.hash) {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [pathname]);
}
