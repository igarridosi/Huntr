/**
 * GET /api/transcripts/status: whether this reader may open transcripts, and
 * what is left of their day. Spends nothing.
 */

import { transcriptsAccess } from "@/lib/transcripts/access";
import type { StatusAnswer } from "@/lib/transcripts/api";
import { privateJson } from "@/lib/transcripts/http";
import { readAllowance } from "@/lib/transcripts/store";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const access = await transcriptsAccess();
    if (access.kind !== "open") return privateJson<StatusAnswer>({ access: access.kind });
    return privateJson<StatusAnswer>({ access: "open", allowance: await readAllowance(access.userId) });
  } catch (error) {
    console.error("[Transcripts]", error instanceof Error ? error.message : error);
    return privateJson({ error: "Upstream failure" }, 502);
  }
}
