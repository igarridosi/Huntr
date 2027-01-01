import type { ReactNode } from "react";
import { ToolAbout } from "@/components/seo/tool-about";
import { toolMetadata } from "@/lib/seo/tools";

export const metadata = toolMetadata("tracks");

export default function TracksLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <ToolAbout tool="tracks" />
    </>
  );
}
