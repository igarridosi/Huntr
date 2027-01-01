import Link from "next/link";
import { TOOLS, type ToolId } from "@/lib/seo/tools";
import { GuestOnly } from "./guest-only";

/**
 * Under each tool, what it is and how to use it, for somebody who has just
 * arrived. It is written on the server, so it is in the page before any
 * script runs: without it, a search engine finds a toolbar and little else.
 *
 * Only for guests. Someone with an account knows the tool, and several of
 * these pages are laid out to fit the window exactly.
 */
export function ToolAbout({ tool }: { tool: ToolId }) {
  const { about, related } = TOOLS[tool];
  const id = `about-${tool}`;
  return (
    <GuestOnly>
      <section aria-labelledby={id} className="mt-14 border-t border-wolf-border/50 pt-10">
        <h2 id={id} className="text-lg font-semibold tracking-[-0.01em] text-snow-peak">
          {about.heading}
        </h2>
        <p className="mt-2 max-w-[70ch] text-sm leading-relaxed text-mist">{about.intro}</p>

        <div className="mt-8 grid gap-x-10 gap-y-7 md:grid-cols-3">
          {about.points.map((point) => (
            <div key={point.title}>
              <h3 className="text-sm font-semibold text-snow-peak">{point.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-mist">{point.text}</p>
            </div>
          ))}
        </div>

        <nav aria-label="Related tools" className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
          <span className="text-mist">Continue with</span>
          {related.map((other) => (
            <Link
              key={other}
              href={TOOLS[other].path}
              className="rounded text-snow-peak underline decoration-sunset-orange/60 underline-offset-4 transition-colors hover:text-sunset-orange focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sunset-orange"
            >
              {TOOLS[other].name}
            </Link>
          ))}
        </nav>
      </section>
    </GuestOnly>
  );
}
