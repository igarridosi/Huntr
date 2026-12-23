import { Lightbulb } from "lucide-react";

/** Tracking is size-specific: the title is large enough that letters read too
    far apart at 0, so it tightens; the caption sits near 0. */
export function InsightsHeader() {
  return (
    <div className="flex items-center gap-3">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sunset-orange/[0.08] ring-1 ring-inset ring-sunset-orange/20">
        <Lightbulb className="h-[18px] w-[18px] text-sunset-orange" />
      </div>
      <div className="min-w-0">
        <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.02em] text-snow-peak">
          Insights
        </h1>
        <p className="mt-0.5 text-[13px] leading-snug text-mist">
          Market ideas and trending opportunities
        </p>
      </div>
    </div>
  );
}
