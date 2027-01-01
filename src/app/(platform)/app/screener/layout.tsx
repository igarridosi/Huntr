import type { ReactNode } from "react";
import { ToolAbout } from "@/components/seo/tool-about";
import { toolMetadata } from "@/lib/seo/tools";

export const metadata = toolMetadata("screener");

export default function ScreenerLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <ToolAbout tool="screener" />
    </>
  );
}
