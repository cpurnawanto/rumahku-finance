import { createClient } from "@supabase/supabase-js";

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ?? "";
const supabaseAnonKey =
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() ?? "";

export const isSupabaseConfigured =
  Boolean(supabaseUrl) &&
  Boolean(supabaseAnonKey) &&
  !supabaseUrl.includes("PROJECT_REF") &&
  !supabaseAnonKey.includes("YOUR_SUPABASE_ANON_KEY");

export const supabase = createClient(
  isSupabaseConfigured ? supabaseUrl : "https://placeholder.supabase.co",
  isSupabaseConfigured ? supabaseAnonKey : "placeholder-anon-key",
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  }
);

/** Formats Error instances and Supabase PostgrestError plain objects into a readable string. */
export function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "object" && err !== null && "message" in err) {
    const e = err as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown };
    const parts = [
      typeof e.code === "string" && e.code ? `[${e.code}]` : "",
      typeof e.message === "string" ? e.message : "",
      typeof e.details === "string" && e.details ? `(${e.details})` : "",
      typeof e.hint === "string" && e.hint ? `Hint: ${e.hint}` : "",
    ].filter(Boolean);
    if (parts.length > 0) return parts.join(" ");
  }
  return fallback;
}
