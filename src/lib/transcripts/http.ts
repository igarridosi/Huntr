import "server-only";
import { NextResponse } from "next/server";
import { transcriptsAccess } from "./access";

export const TICKER_RE = /^[A-Z0-9.\-]{1,12}$/;

/** One reader's, never a shared cache's. */
export const privateJson = <T>(body: T, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** Runs for a reader who may see transcripts; anyone else gets a bare refusal. */
export async function forReader(run: (userId: string) => Promise<NextResponse>): Promise<NextResponse> {
  try {
    const access = await transcriptsAccess();
    if (access.kind === "guest") return privateJson({ error: "Sign in required" }, 401);
    if (access.kind === "closed") return privateJson({ error: "Not available" }, 403);
    return await run(access.userId);
  } catch (error) {
    console.error("[Transcripts]", error instanceof Error ? error.message : error);
    return privateJson({ error: "Upstream failure" }, 502);
  }
}
