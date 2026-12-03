-- Digital SchoolVerse - migration 0039: weekly summaries for parents
-- Run in the Supabase SQL editor AFTER 0038_bus_pickup_dropoff.sql.
-- This migration does NOT edit any earlier migration.
--
-- What it does:
--   1. schools gains weekly_digest_enabled (default true): when on,
--      non-urgent parent notifications wait for the weekly summary
--      instead of alerting parents straight away. Only urgent
--      things notify parents straight away - sickbay, emergency and
--      sent home, the existing alert types in src/lib/sickbay.ts,
--      which are NOT changed by this migration. No new urgent type
--      is invented here.
--   2. parent_digest_items - one row per non-urgent item queued for
--      a parent (kind, title, body, link, week it belongs to).
--      Delivered items are marked delivered when the summary goes
--      out, so nothing is sent twice.
--   3. parent_weekly_digests - one row per parent per week: the
--      summary text built from that week's queued items, sent as a
--      single in-portal notification (kind 'weekly-digest').
--      Unique on school + parent + week, so re-sending the same
--      week updates the same row.
--   4. RLS follows the 0002 / 0012 school pattern: same-school
--      authenticated users can read; same-school staff (admin and
--      teachers) can queue items and send digests; the platform
--      owner can do both.
--   5. Reserves 'weekly-summaries' as a school slug (same pattern
--      as migration 0027).

-- ---------------------------------------------------------------- 1. school switch
alter table public.schools
  add column if not exists weekly_digest_enabled boolean not null default true;

-- ---------------------------------------------------------------- 2. queued items
create table if not exists public.parent_digest_items (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  parent_profile_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null,
  title text not null,
  body text not null,
  link text,
  student_id uuid references public.students(id) on delete set null,
  week_start date not null,
  delivered boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists parent_digest_items_parent_idx
  on public.parent_digest_items(school_id, parent_profile_id, week_start, delivered);

alter table public.parent_digest_items enable row level security;

create policy "parent digest items school read" on public.parent_digest_items
  for select to authenticated
  using (public.is_platform_owner() or school_id = public.my_school_id());

create policy "parent digest items staff insert" on public.parent_digest_items
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'teacher')
  );

create policy "parent digest items staff update" on public.parent_digest_items
  for update to authenticated
  using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'teacher')
  )
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'teacher')
  );

-- ---------------------------------------------------------------- 3. sent digests
create table if not exists public.parent_weekly_digests (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  parent_profile_id uuid not null references public.profiles(id) on delete cascade,
  week_start date not null,
  summary_text text not null,
  status text not null default 'Sent'
    check (status in ('Draft', 'Sent')),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (school_id, parent_profile_id, week_start)
);
create index if not exists parent_weekly_digests_parent_idx
  on public.parent_weekly_digests(school_id, parent_profile_id, week_start desc);

alter table public.parent_weekly_digests enable row level security;

create policy "parent weekly digests school read" on public.parent_weekly_digests
  for select to authenticated
  using (public.is_platform_owner() or school_id = public.my_school_id());

create policy "parent weekly digests staff insert" on public.parent_weekly_digests
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'teacher')
  );

create policy "parent weekly digests staff update" on public.parent_weekly_digests
  for update to authenticated
  using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'teacher')
  )
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and public.my_role() = 'teacher')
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
      'questionnaires', 'extra-lessons', 'bus', 'weekly-summaries'
    )
  );
