-- Digital SchoolVerse - migration 0035: Records centre route word
-- Run in the Supabase SQL editor AFTER 0034_student_transfers.sql.
-- This migration does NOT edit any earlier migration.
--
-- What it does:
--   1. Reserves 'records' as a school slug, so no school can take
--      the Records centre's address (same pattern as migration
--      0027, which reserved the other feature route words).
--   2. No new table: the Records centre is a records / export view
--      over data already in the portal (school profile, students,
--      teachers, parents, classes, attendance, scores, sickbay
--      events, weekly summaries, homework and student bios) - see
--      src/components/workspace/records.tsx. Nothing is duplicated
--      into a second database.
--   3. No RLS change: every table the Records centre reads already
--      has school-scoped read policies (migrations 0002 / 0012 and
--      the feature migrations), so the centre only ever shows the
--      signed-in user's own school.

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
      'summaries', 'homework-reminders', 'games', 'records'
    )
  );
