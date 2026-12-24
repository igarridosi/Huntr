import "server-only";
import { createClient } from "@/lib/supabase/server";

/**
 * Who may see transcripts. `open`: this account. `guest`: anyone with an
 * account may, and this reader has none. `closed`: not offered to them.
 */
export type TranscriptsAccess = { kind: "open"; userId: string } | { kind: "guest" } | { kind: "closed" };

/** Asked on every request, against the auth server: never from a cookie taken at its word. */
export async function transcriptsAccess(): Promise<TranscriptsAccess> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  const userId = data.user?.id;

  // Anything but the exact word is the closed one: a typo must not open it.
  if (process.env.TRANSCRIPTS_ACCESS?.trim() === "accounts") {
    return userId ? { kind: "open", userId } : { kind: "guest" };
  }
  const owners = (process.env.TRANSCRIPTS_OWNER_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean);
  return userId && owners.includes(userId) ? { kind: "open", userId } : { kind: "closed" };
}
