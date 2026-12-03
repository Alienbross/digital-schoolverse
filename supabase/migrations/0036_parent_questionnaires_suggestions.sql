-- Digital SchoolVerse - migration 0036: parent questionnaire and suggestion box
-- Run in the Supabase SQL editor AFTER 0035_records_centre.sql.
-- This migration does NOT edit any earlier migration.
--
-- What it does:
--   1. parent_questionnaires - one row per questionnaire the admin
--      creates for parents. Questions are a JSON array of short
--      strings in `questions` (short answers only - each answer is
--      a short text reply). Status: Draft (not shown to parents),
--      Active (parents can answer), Closed (no more answers).
--   2. parent_questionnaire_answers - one row per parent per
--      questionnaire (unique on questionnaire + parent, so a parent
--      answering again updates the same row). Answers are a JSON
--      object keyed by question number. An answer may name the
--      child it is about (student_id, optional).
--   3. parent_suggestions - the suggestion box: one row per
--      suggestion a parent writes. The admin reads it and can reply
--      (reply + replied_at + status Replied). Status: Open | Replied.
--   4. RLS follows the 0002 / 0012 school pattern: same-school
--      authenticated users can read their school's rows; the school
--      admin creates questionnaires and replies to suggestions;
--      parents insert their own answers and suggestions and update
--      their own answer.
--   5. Reserves 'questionnaires' as a school slug (same pattern as
--      migration 0027).

-- ---------------------------------------------------------------- 1. questionnaires
create table if not exists public.parent_questionnaires (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  title text not null,
  questions jsonb not null default '[]'::jsonb,
  status text not null default 'Draft'
    check (status in ('Draft', 'Active', 'Closed')),
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists parent_questionnaires_school_idx
  on public.parent_questionnaires(school_id, created_at desc);

alter table public.parent_questionnaires enable row level security;

create policy "parent questionnaires school read" on public.parent_questionnaires
  for select to authenticated
  using (public.is_platform_owner() or school_id = public.my_school_id());

create policy "parent questionnaires admin insert" on public.parent_questionnaires
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

create policy "parent questionnaires admin update" on public.parent_questionnaires
  for update to authenticated
  using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  )
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

-- ---------------------------------------------------------------- 2. answers
create table if not exists public.parent_questionnaire_answers (
  id uuid primary key default gen_random_uuid(),
  questionnaire_id uuid not null references public.parent_questionnaires(id) on delete cascade,
  school_id uuid not null references public.schools(id) on delete cascade,
  parent_id uuid not null references public.parents(id) on delete cascade,
  student_id uuid references public.students(id) on delete set null,
  answers jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (questionnaire_id, parent_id)
);
create index if not exists parent_questionnaire_answers_q_idx
  on public.parent_questionnaire_answers(questionnaire_id, created_at desc);

alter table public.parent_questionnaire_answers enable row level security;

create policy "questionnaire answers school read" on public.parent_questionnaire_answers
  for select to authenticated
  using (public.is_platform_owner() or school_id = public.my_school_id());

-- A parent answers with their own parent row (or the admin/owner).
create policy "questionnaire answers parent insert" on public.parent_questionnaire_answers
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'parent'
        and exists (select 1 from public.profiles p
                    where p.id = auth.uid() and p.parent_id = parent_id))
  );

create policy "questionnaire answers parent update" on public.parent_questionnaire_answers
  for update to authenticated
  using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'parent'
        and exists (select 1 from public.profiles p
                    where p.id = auth.uid() and p.parent_id = parent_id))
  )
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'parent'
        and exists (select 1 from public.profiles p
                    where p.id = auth.uid() and p.parent_id = parent_id))
  );

-- ---------------------------------------------------------------- 3. suggestion box
create table if not exists public.parent_suggestions (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  parent_id uuid not null references public.parents(id) on delete cascade,
  student_id uuid references public.students(id) on delete set null,
  suggestion text not null,
  reply text,
  reply_by uuid,
  status text not null default 'Open'
    check (status in ('Open', 'Replied')),
  created_at timestamptz not null default now(),
  replied_at timestamptz
);
create index if not exists parent_suggestions_school_idx
  on public.parent_suggestions(school_id, created_at desc);

alter table public.parent_suggestions enable row level security;

create policy "parent suggestions school read" on public.parent_suggestions
  for select to authenticated
  using (public.is_platform_owner() or school_id = public.my_school_id());

create policy "parent suggestions parent insert" on public.parent_suggestions
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'parent'
        and exists (select 1 from public.profiles p
                    where p.id = auth.uid() and p.parent_id = parent_id))
  );

-- Admin / owner replies: reply text + status Replied + replied_at.
create policy "parent suggestions admin update" on public.parent_suggestions
  for update to authenticated
  using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  )
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

-- ---------------------------------------------------------------- 4. reserve the route word
alter table public.schools drop constraint if exists schools_slug_format;
alter table public.schools
  add constraint schools_slug_format
  check (
    slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    and char_length(slug) between 2 and 50
    and slug not in (
      'login', 'invite', 'reset-password', 'mother-board', 'api', '_next',
      'setup', 'classes', 'subjects', 'students', 'teachers', 'parents',
      'plan', 'favicon.ico', 'admin', 'dashboard', 'school', 'schools',
      'teacher', 'student', 'parent', 'news',
      'votes', 'teacher-profiles', 'my-bio', 'student-bio', 'sickbay',
      'summaries', 'homework-reminders', 'games', 'records',
      'questionnaires'
    )
  );
