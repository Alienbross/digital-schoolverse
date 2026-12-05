-- Digital SchoolVerse - migration 0049: game scores for the class leaderboard
--
--   The games rework (2026-12-05) adds a class leaderboard: pupils
--   see where they stand in their class, per subject. Personal
--   progress (levels, badges, stars) lives on the device; only round
--   scores are shared, in this table, so the leaderboard can be
--   read by anyone in the same school.
--
--   One row per round a pupil finishes. Parents play for fun only -
--   their rounds are never saved here, so the class standings stay
--   pupils only.

create table if not exists public.game_scores (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  subject text not null check (subject in ('maths', 'english', 'affairs')),
  score integer not null default 0,
  correct integer not null default 0,
  stars integer not null default 0,
  is_daily boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.game_scores enable row level security;

-- A pupil saves only their own rounds, in their own school.
create policy "game_scores insert own" on public.game_scores
  for insert to authenticated
  with check (
    student_id = (select student_id from public.profiles where id = auth.uid())
    and school_id = public.my_school_id()
  );

-- Anyone in the school can read the scores, to build the leaderboard.
create policy "game_scores read own school" on public.game_scores
  for select to authenticated
  using (school_id = public.my_school_id());
