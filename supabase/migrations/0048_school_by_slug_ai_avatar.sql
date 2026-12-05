-- Digital SchoolVerse - migration 0048: school_by_slug returns ai_avatar
--
--   The AI avatar was only readable through a direct client-side
--   query on public.schools, gated by RLS (id = my_school_id(),
--   which reads the signed-in profile's school_id). That read
--   silently returns nothing when the profile has no school_id set,
--   so the avatar component fell back to the generic robot instead
--   of the school's own avatar - the teacher on greenfield saw the
--   robot, not Victory's owl. The public slug lookup is SECURITY
--   DEFINER and returns branding fields only, so the avatar belongs
--   there with the logo and colours.
--
--   CREATE OR REPLACE cannot change a function's return type, so the
--   old function is dropped first. No data changes; the grant is
--   re-applied after the drop.

drop function if exists public.school_by_slug(text);

create or replace function public.school_by_slug(p_slug text)
returns table (
  id uuid,
  slug text,
  name text,
  motto text,
  logo_url text,
  ai_avatar text
)
language sql stable security definer set search_path = public as $$
  select s.id, s.slug, s.name, s.motto, s.logo_url, s.ai_avatar
  from public.schools s
  where s.slug = p_slug;
$$;

grant execute on function public.school_by_slug(text) to anon, authenticated;
