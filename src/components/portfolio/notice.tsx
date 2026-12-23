import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";

/** Something to read before going on, with an optional button beside it. */
export function Notice({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-lg bg-golden-hour/10 px-3 py-2.5 text-xs leading-relaxed text-snow-peak ring-1 ring-inset ring-golden-hour/25"
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-golden-hour" aria-hidden />
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  );
}
