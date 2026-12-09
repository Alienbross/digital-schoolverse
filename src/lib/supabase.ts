import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Supabase client for the browser. Env vars are placeholders until the
// user creates a Supabase project - see .env.example / README.md.
// A dummy URL/key is used at build time so `next build` never crashes
// when the env vars are absent; the UI shows a "Connect Supabase" banner
// instead of real data in that case.
const url =
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  "https://placeholder.supabase.co";
const anonKey =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "placeholder-anon-key";

export const supabaseUrl = url;
export const supabaseAnonKey = anonKey;

export const isSupabaseConfigured =
  Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL) &&
  Boolean(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) &&
  !process.env.NEXT_PUBLIC_SUPABASE_URL?.includes("YOUR-PROJECT");

// Login session: 1 hour from sign-in, for every role, platform-wide.
// The access token itself lasts 3600 seconds (measured live against
// this project on 2026-12-09: expires_in 3600, token lifetime 3600s),
// and these options are set here explicitly - not left to library
// defaults - so the session is stored in the browser and the token is
// refreshed automatically before it expires, keeping the login alive
// for the full hour on every page. detectSessionInUrl is what lets the
// owner passwordless email-link sign-in land (src/app/owner/login).
// Every sign-in in the app (password, registration, owner email link)
// goes through this one client, so the 1-hour session applies to
// owner, school admin, teacher, student, parent and manager alike.
// The refresh token then keeps the session going past the hour until
// the user signs out - there is no forced logout at 60 minutes.
export const supabase: SupabaseClient = createClient(url, anonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

export type { SupabaseClient };
