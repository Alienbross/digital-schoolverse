-- Digital SchoolVerse - migration 0037: extra lessons
-- Run in the Supabase SQL editor AFTER 0036_parent_questionnaires_suggestions.sql.
-- This migration does NOT edit any earlier migration.
--
-- What it does:
--   1. extra_lessons - one row per extra lesson a teacher offers:
--      subject, day of the week (school days, Monday to Friday),
--      start and end time, and status (Open | Closed). Free by
--      default - no payment column, no fee is charged anywhere.
--   2. extra_lesson_enrolments - one row per pupil enrolled in a
--      lesson, by their parent (unique on lesson + pupil, so a child
--      cannot be enrolled twice in the same lesson). Status:
--      Enrolled | Cancelled.
--   3. RLS follows the 0002 / 0012 school pattern: same-school
--      authenticated users can read; a teacher inserts their own
--      lessons and closes them; a parent enrols their own child
--      (checked against their profile's parent row) and cancels
--      that enrolment; the school admin can close any lesson.
--   4. Reserves 'extra-lessons' as a school slug (same pattern as
--      migration 0027).

-- ---------------------------------------------------------------- 1. lessons
create table if not exists public.extra_lessons (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  teacher_id uuid not null references public.teachers(id) on delete cascade,
  subject_id uuid references public.subjects(id) on delete set null,
  day_of_week text not null
    check (day_of_week in ('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday')),
  start_time time not null,
  end_time time not null,
  status text not null default 'Open'
    check (status in ('Open', 'Closed')),
  created_at timestamptz not null default now(),
  check (end_time > start_time)
);
create index if not exists extra_lessons_school_idx
  on public.extra_lessons(school_id, day_of_week, start_time);

alter table public.extra_lessons enable row level security;

create policy "extra lessons school read" on public.extra_lessons
  for select to authenticated
  using (public.is_platform_owner() or school_id = public.my_school_id());

-- A teacher offers a lesson under their own teacher row.
create policy "extra lessons teacher insert" on public.extra_lessons
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'teacher'
        and exists (select 1 from public.profiles p
                    where p.id = auth.uid() and p.teacher_id = teacher_id))
  );

create policy "extra lessons teacher update" on public.extra_lessons
  for update to authenticated
  using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'teacher'
        and exists (select 1 from public.profiles p
                    where p.id = auth.uid() and p.teacher_id = teacher_id))
  )
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'teacher'
        and exists (select 1 from public.profiles p
                    where p.id = auth.uid() and p.teacher_id = teacher_id))
  );

-- ---------------------------------------------------------------- 2. enrolments
create table if not exists public.extra_lesson_enrolments (
  id uuid primary key default gen_random_uuid(),
  lesson_id uuid not null references public.extra_lessons(id) on delete cascade,
  school_id uuid not null references public.schools(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  parent_id uuid not null references public.parents(id) on delete cascade,
  status text not null default 'Enrolled'
    check (status in ('Enrolled', 'Cancelled')),
  created_at timestamptz not null default now(),
  unique (lesson_id, student_id)
);
create index if not exists extra_lesson_enrolments_lesson_idx
  on public.extra_lesson_enrolments(lesson_id, status);
create index if not exists extra_lesson_enrolments_parent_idx
  on public.extra_lesson_enrolments(parent_id, status);

alter table public.extra_lesson_enrolments enable row level security;

create policy "extra lesson enrolments school read" on public.extra_lesson_enrolments
  for select to authenticated
  using (public.is_platform_owner() or school_id = public.my_school_id());

-- A parent enrols their own child (checked against their profile's
-- parent row and the parent-child link).
create policy "extra lesson enrolments parent insert" on public.extra_lesson_enrolments
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'parent'
        and exists (select 1 from public.profiles p
                    where p.id = auth.uid() and p.parent_id = parent_id)
        and exists (select 1 from public.parent_children pc
                    where pc.parent_id = parent_id and pc.student_id = student_id))
  );

-- A parent cancels their own child's enrolment; the admin cancels any.
create policy "extra lesson enrolments parent update" on public.extra_lesson_enrolments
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

-- ---------------------------------------------------------------- 3. reserve the route word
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
      'questionnaires', 'extra-lessons'
    )
  );
