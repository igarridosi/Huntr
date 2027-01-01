import type { ReactNode } from "react";
import { ToolAbout } from "@/components/seo/tool-about";
import { toolMetadata } from "@/lib/seo/tools";

export const metadata = toolMetadata("earnings");

export default function EarningsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <ToolAbout tool="earnings" />
    </>
  );
}
