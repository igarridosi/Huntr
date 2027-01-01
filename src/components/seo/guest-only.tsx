"use client";

import type { ReactNode } from "react";
import { useSupabase } from "@/providers/supabase-provider";

/** Served to everyone and taken away once the reader turns out to be signed in. */
export function GuestOnly({ children }: { children: ReactNode }) {
  const { user } = useSupabase();
  return user ? null : children;
}
