import type { Metadata } from "next";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";

/** Per-school layout: the tab favicon, home-screen icon and
 *  manifest come from the school itself, in the first HTML the
 *  browser sees. (The theme colour is still set live in the browser
 *  by SchoolBranding - viewport metadata cannot use per-request data
 *  without blocking the page.)
 *
 *  Why this exists (2026-12-04): the logo was already served by the
 *  per-school manifest and swapped in by the SchoolBranding client
 *  component - but the browser fetches the tab favicon when the page
 *  first loads, before that client code runs, and then caches it, so
 *  users kept seeing the platform icon instead of their school's
 *  logo. Putting the school's logo in the server-rendered metadata
 *  means the tab icon is right from the very first load. The client
 *  swap in SchoolBranding stays as the fallback for moving between
 *  schools inside the app.
 *
 *  Branding comes from the public school_by_slug RPC (migration
 *  0004, colours in 0010), so it works before anyone signs in. When
 *  the slug is unknown, or Supabase is not configured, nothing is
 *  returned here and the root layout's platform metadata applies.
 */

type SchoolBrandingRow = {
  name: string;
  logo_url: string | null;
  primary_color?: string | null;
  logo_color?: string | null;
};

async function fetchSchool(slug: string): Promise<SchoolBrandingRow | null> {
  if (!isSupabaseConfigured || !slug) return null;
  const { data, error } = await supabase.rpc("school_by_slug", {
    p_slug: slug,
  });
  if (error || !data) return null;
  const row = Array.isArray(data) ? data[0] : data;
  return row ? (row as SchoolBrandingRow) : null;
}

function iconType(url: string): string {
  if (/\.png(\?|$)/i.test(url)) return "image/png";
  if (/\.webp(\?|$)/i.test(url)) return "image/webp";
  return "image/jpeg";
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ school: string }>;
}): Promise<Metadata> {
  const { school: slug } = await params;
  const row = await fetchSchool(slug);
  if (!row) return {};
  const metadata: Metadata = {
    title: `${row.name} - Digital SchoolVerse`,
    manifest: `/${slug}/manifest.webmanifest`,
  };
  if (row.logo_url) {
    const type = iconType(row.logo_url);
    metadata.icons = {
      icon: [{ url: row.logo_url, type }],
      apple: [{ url: row.logo_url, type }],
    };
  }
  return metadata;
}

export default function SchoolLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
