import type { ComponentType, ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The one heading every card on the portfolio page uses: the icon in a soft
 * tile, the title a size up from the body, and an optional line saying what
 * the card answers. One component so the page reads as one system.
 */
export function SectionTitle({
  icon: Icon,
  title,
  description,
  className,
}: {
  icon: ComponentType<{ className?: string }>;
  title: ReactNode;
  description?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 items-center gap-3", className)}>
      <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sunset-orange/[0.09] ring-1 ring-inset ring-sunset-orange/20">
        <Icon className="h-[17px] w-[17px] text-sunset-orange" />
      </span>
      <div className="min-w-0">
        <h2 className="text-[17px] font-semibold leading-tight tracking-[-0.015em] text-snow-peak">{title}</h2>
        {description ? <p className="mt-0.5 text-xs leading-snug text-mist/75">{description}</p> : null}
      </div>
    </div>
  );
}
