import { createClient } from "@supabase/supabase-js";

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ?? "";
const supabaseAnonKey =
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() ?? "";

export const isSupabaseConfigured =
  Boolean(supabaseUrl) &&
  Boolean(supabaseAnonKey) &&
  !supabaseUrl.includes("PROJECT_REF") &&
  !supabaseAnonKey.includes("YOUR_SUPABASE_ANON_KEY");

export const supabaseHost = (() => {
  if (!supabaseUrl) return "(kosong)";
  try {
    return new URL(supabaseUrl).host;
  } catch {
    return `URL tidak valid: ${supabaseUrl}`;
  }
})();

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

/** Formats Error instances, Supabase PostgrestError objects, or unknown values into a readable string. */
export function getErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim()) return err;
  if (err instanceof Error) {
    return err.message ? `${err.name}: ${err.message}` : err.name || fallback;
  }
  if (typeof err === "object" && err !== null) {
    const e = err as Record<string, unknown>;
    const parts = [
      typeof e.code === "string" && e.code ? `[${e.code}]` : "",
      typeof e.status === "number" ? `HTTP ${e.status}` : "",
      typeof e.message === "string" ? e.message : "",
      typeof e.error_description === "string" ? e.error_description : "",
      typeof e.error === "string" ? e.error : "",
      typeof e.details === "string" && e.details ? `(${e.details})` : "",
      typeof e.hint === "string" && e.hint ? `Hint: ${e.hint}` : "",
    ].filter(Boolean);
    if (parts.length > 0) return parts.join(" ");
    try {
      const raw = JSON.stringify(err);
      if (raw && raw !== "{}") return raw;
    } catch {
      // ignore circular
    }
  }
  return `${fallback} (${String(err)})`;
}
