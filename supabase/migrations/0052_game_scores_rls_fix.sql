-- Digital SchoolVerse - migration 0052: fix game_scores RLS recursion
-- Run in the Supabase SQL editor AFTER 0051_parent_identity_resolution.sql.
-- This migration does NOT edit 0001-0051.
--
-- The bug: migration 0049 gave game_scores an insert policy
-- ("game_scores insert own") that proved the caller with a direct
-- subquery on public.profiles:
--   student_id = (select student_id from public.profiles where id = auth.uid())
-- Live, finishing a games round fails with "Your score could not be
-- saved: infinite recursion detected in policy for relation
-- profiles", because profiles has a self-referencing SELECT policy,
-- so any profiles subquery inside another policy recurses back into
-- profiles policies. Retry fails the same way, so no score row is
-- ever saved and parents never see scores. This is the exact pattern
-- migration 0028 documented and fixed for parent_game_settings;
-- 0049 reintroduced it.
--
-- The fix: never query public.profiles directly from a policy. Add
-- public.my_student_id(), a SECURITY DEFINER helper in the same style
-- as my_role() / my_school_id() (0002) and my_parent_id() (0005,
-- reworked in 0051): it reads profiles while bypassing RLS, so it
-- cannot recurse. The insert policy is rewritten to use it.
--
-- Access is preserved exactly:
--   - Insert: a pupil saves only their own rounds (student_id must be
--     the student record on their own profile), in their own school.
--     Nobody can insert a score for another pupil or another school.
--   - Read: untouched. "game_scores read own school" only calls
--     my_school_id() (SECURITY DEFINER), so it never recursed; anyone
--     signed in to the same school - classmates building the
--     leaderboard, parents reading their child's scores - reads as
--     before. School scoping is unchanged.
--   - No update or delete policy exists, so scores stay append-only.
--
-- No passwords, tokens or keys are added anywhere, and no new env
-- vars are needed.

-- ---------------------------------------------------------------- helper
create or replace function public.my_student_id()
returns uuid
language sql stable security definer set search_path = public as $$
  select student_id from public.profiles where id = auth.uid();
$$;

grant execute on function public.my_student_id() to authenticated;

-- ---------------------------------------------------------------- RLS fix
-- Insert: only the pupil the row belongs to, in their own school.
drop policy if exists "game_scores insert own" on public.game_scores;
create policy "game_scores insert own" on public.game_scores
  for insert to authenticated
  with check (
    student_id = public.my_student_id()
    and school_id = public.my_school_id()
  );
