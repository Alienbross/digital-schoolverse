-- Digital SchoolVerse - migration 0050: school_by_slug restores colours
--
--   Migration 0048 rewrote school_by_slug to add ai_avatar, but its
--   new return type dropped primary_color and logo_color, which the
--   old function returned (migration 0010). SchoolBranding reads the
--   school colour from this RPC (effectivePrimaryColor in
--   src/lib/branding.ts) and the per-school manifest route reads it
--   too, so since 0048 every school portal fell back to the default
--   Royal Blue instead of its own colour. This restores both columns
--   alongside ai_avatar. No data changes; the grant is re-applied
--   after the drop (CREATE OR REPLACE cannot change a return type).

drop function if exists public.school_by_slug(text);

create or replace function public.school_by_slug(p_slug text)
returns table (
  id uuid,
  slug text,
  name text,
  motto text,
  logo_url text,
  primary_color text,
  logo_color text,
  ai_avatar text
)
language sql stable security definer set search_path = public as $$
  select s.id, s.slug, s.name, s.motto, s.logo_url, s.primary_color, s.logo_color, s.ai_avatar
  from public.schools s
  where s.slug = p_slug;
$$;

grant execute on function public.school_by_slug(text) to anon, authenticated;
