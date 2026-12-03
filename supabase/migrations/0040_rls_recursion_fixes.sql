-- Digital SchoolVerse - migration 0040: RLS recursion fixes (extra lessons, bus, questionnaires)
-- Run in the Supabase SQL editor AFTER 0039_weekly_summaries_for_parents.sql.
-- This migration does NOT edit any earlier migration.
--
-- Two live bugs, found in live verification on greenfield 2026-12-03:
--
-- Bug 1 - extra lessons FAIL: as teacher Bisi Alabi, offering a
-- lesson time fails with "infinite recursion detected in policy for
-- relation profiles". Cause: the insert / update policies on
-- extra_lessons and extra_lesson_enrolments (migration 0037) prove
-- the caller with a direct subquery on public.profiles:
--   exists (select 1 from public.profiles p where p.id = auth.uid()
--           and p.teacher_id = teacher_id)
-- profiles has a self-referencing SELECT policy, so any profiles
-- subquery inside another policy recurses. This is the same bug
-- fixed in migration 0028 (parent game settings).
-- Fix (same pattern as 0028): never query public.profiles directly
-- from a policy. Use the SECURITY DEFINER helpers, which read
-- profiles while bypassing RLS and so cannot recurse:
--   teacher_id = public.my_teacher_id()   (from migration 0005)
--   parent_id = public.my_parent_id()     (from migration 0005)
--   public.is_parent_of(student_id)       (from migration 0028)
--
-- Bug 2 - bus page display defect: as admin, bus staff and bus
-- pupils save fine, but after reload the rows render as "Unknown
-- staff" / "Unknown pupil" and the pupil dropdown intermittently
-- shows only "- Choose a pupil -". Cause: the page resolves display
-- names with direct client-side reads of the teachers / students /
-- classes tables, which RLS can block for the caller. Same root
-- cause as the sickbay fix in migration 0029, same fix: resolve
-- the names inside a SECURITY DEFINER function that runs past RLS.
-- Fix: public.school_people(p_school_id) returns the teachers,
-- students, classes and subjects of the caller's own school (or any
-- school for the platform owner) as one jsonb object. The bus page
-- (and the extra-lessons page, which shares the same lookup
-- pattern) now call it instead of reading those tables directly.
--
-- Same class, fixed here too before it is hit live:
-- - parent questionnaire answers + suggestion box (migration
--   0036) prove the parent with the same direct profiles subquery,
--   so a parent answering a questionnaire or writing a suggestion
--   would fail the same way. Rewritten to my_parent_id().
-- - bus trips / bus marks staff policies (migration 0038) prove bus
--   staff by joining bus_staff to public.profiles directly, so a
--   driver assistant marking a pupil would fail the same way.
--   Rewritten to the new SECURITY DEFINER public.is_bus_staff().

-- ---------------------------------------------------------------- helpers
-- True when the caller is registered bus staff in their own school.
create or replace function public.is_bus_staff()
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.bus_staff bs
    where bs.school_id = public.my_school_id()
      and bs.teacher_id = public.my_teacher_id()
  );
$$;

grant execute on function public.is_bus_staff() to authenticated;

-- Teachers, students, classes and subjects of one school, for
-- display names. Only the caller's own school (or any school for
-- the platform owner); anything else returns null.
create or replace function public.school_people(p_school_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'teachers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'first_name', first_name, 'last_name', last_name, 'role', role)
        order by last_name)
      from public.teachers where school_id = p_school_id
    ), '[]'::jsonb),
    'students', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'first_name', first_name, 'last_name', last_name,
        'admission_no', admission_no, 'class_id', class_id)
        order by last_name)
      from public.students where school_id = p_school_id
    ), '[]'::jsonb),
    'classes', coalesce((
      select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name)
      from public.classes where school_id = p_school_id
    ), '[]'::jsonb),
    'subjects', coalesce((
      select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name)
      from public.subjects where school_id = p_school_id
    ), '[]'::jsonb)
  )
  where public.is_platform_owner()
     or p_school_id = public.my_school_id();
$$;

grant execute on function public.school_people(uuid) to authenticated;

-- ---------------------------------------------------------------- Bug 1: extra lessons (0037)
-- Teacher insert: own teacher row via my_teacher_id(), no profiles read.
drop policy if exists "extra lessons teacher insert" on public.extra_lessons;
create policy "extra lessons teacher insert" on public.extra_lessons
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'teacher'
        and teacher_id = public.my_teacher_id())
  );

drop policy if exists "extra lessons teacher update" on public.extra_lessons;
create policy "extra lessons teacher update" on public.extra_lessons
  for update to authenticated
  using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'teacher'
        and teacher_id = public.my_teacher_id())
  )
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'teacher'
        and teacher_id = public.my_teacher_id())
  );

-- Parent enrolment: own parent row via my_parent_id(), and the child
-- link via is_parent_of() (0028) - no profiles or parent_children read.
drop policy if exists "extra lesson enrolments parent insert" on public.extra_lesson_enrolments;
create policy "extra lesson enrolments parent insert" on public.extra_lesson_enrolments
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'parent'
        and parent_id = public.my_parent_id()
        and public.is_parent_of(student_id))
  );

drop policy if exists "extra lesson enrolments parent update" on public.extra_lesson_enrolments;
create policy "extra lesson enrolments parent update" on public.extra_lesson_enrolments
  for update to authenticated
  using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'parent'
        and parent_id = public.my_parent_id())
  )
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'parent'
        and parent_id = public.my_parent_id())
  );

-- ---------------------------------------------------------------- Bug 2: bus staff checks (0038)
-- Trips and marks: caller is bus staff via is_bus_staff(), no profiles read.
drop policy if exists "bus trips staff insert" on public.bus_trips;
create policy "bus trips staff insert" on public.bus_trips
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.is_bus_staff())
  );

drop policy if exists "bus marks staff insert" on public.bus_marks;
create policy "bus marks staff insert" on public.bus_marks
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.is_bus_staff())
  );

drop policy if exists "bus marks staff update" on public.bus_marks;
create policy "bus marks staff update" on public.bus_marks
  for update to authenticated
  using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.is_bus_staff())
  )
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.is_bus_staff())
  );

-- ---------------------------------------------------------------- Same class: questionnaires + suggestions (0036)
-- Parent answers / suggestions: own parent row via my_parent_id().
drop policy if exists "questionnaire answers parent insert" on public.parent_questionnaire_answers;
create policy "questionnaire answers parent insert" on public.parent_questionnaire_answers
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'parent'
        and parent_id = public.my_parent_id())
  );

drop policy if exists "questionnaire answers parent update" on public.parent_questionnaire_answers;
create policy "questionnaire answers parent update" on public.parent_questionnaire_answers
  for update to authenticated
  using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'parent'
        and parent_id = public.my_parent_id())
  )
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'parent'
        and parent_id = public.my_parent_id())
  );

drop policy if exists "parent suggestions parent insert" on public.parent_suggestions;
create policy "parent suggestions parent insert" on public.parent_suggestions
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'parent'
        and parent_id = public.my_parent_id())
  );
