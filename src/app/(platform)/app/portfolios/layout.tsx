import type { ReactNode } from "react";
import { ToolAbout } from "@/components/seo/tool-about";
import { toolMetadata } from "@/lib/seo/tools";

export const metadata = toolMetadata("portfolios");

export default function PortfoliosLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <ToolAbout tool="portfolios" />
    </>
  );
}
