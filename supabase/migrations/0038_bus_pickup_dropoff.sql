-- Digital SchoolVerse - migration 0038: bus pickup and drop-off alerts
-- Run in the Supabase SQL editor AFTER 0037_extra_lessons.sql.
-- This migration does NOT edit any earlier migration.
--
-- What it does:
--   1. bus_staff - staff registered by the admin as Driver or
--      Driver assistant, linked to their teacher / staff row.
--   2. bus_riders - the list of pupils taking the bus, uploaded by
--      the admin (one row per pupil, optional route name).
--   3. bus_trips - one row per school day per direction (Morning
--      pickup, Afternoon drop-off).
--   4. bus_marks - one row per pupil per trip: Picked up (morning)
--      or Dropped (afternoon), marked by the driver assistant from
--      a checklist. Unique on trip + pupil, so re-marking updates
--      the same row.
--   5. RLS follows the 0002 / 0012 school pattern: same-school
--      authenticated users can read; the school admin registers
--      staff and riders; the registered driver / driver assistant
--      (or the admin) records trips and marks. Parent alerts are
--      in-portal notification rows (kind 'bus') written through the
--      notify_recipients RPC (migration 0027) - see src/lib/bus.ts.
--      In-portal only: no SMS and no WhatsApp, ever.
--   6. Reserves 'bus' as a school slug (same pattern as migration
--      0027).

-- ---------------------------------------------------------------- 1. bus staff
create table if not exists public.bus_staff (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  teacher_id uuid not null references public.teachers(id) on delete cascade,
  bus_role text not null check (bus_role in ('Driver', 'Driver assistant')),
  created_at timestamptz not null default now(),
  unique (school_id, teacher_id, bus_role)
);
create index if not exists bus_staff_school_idx
  on public.bus_staff(school_id, bus_role);

alter table public.bus_staff enable row level security;

create policy "bus staff school read" on public.bus_staff
  for select to authenticated
  using (public.is_platform_owner() or school_id = public.my_school_id());

create policy "bus staff admin insert" on public.bus_staff
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

create policy "bus staff admin delete" on public.bus_staff
  for delete to authenticated
  using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

-- ---------------------------------------------------------------- 2. bus riders
create table if not exists public.bus_riders (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  route_name text,
  created_at timestamptz not null default now(),
  unique (school_id, student_id)
);
create index if not exists bus_riders_school_idx
  on public.bus_riders(school_id, route_name);

alter table public.bus_riders enable row level security;

create policy "bus riders school read" on public.bus_riders
  for select to authenticated
  using (public.is_platform_owner() or school_id = public.my_school_id());

create policy "bus riders admin insert" on public.bus_riders
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

create policy "bus riders admin delete" on public.bus_riders
  for delete to authenticated
  using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

-- ---------------------------------------------------------------- 3. trips
create table if not exists public.bus_trips (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  trip_date date not null,
  direction text not null check (direction in ('Morning', 'Afternoon')),
  recorded_by uuid,
  created_at timestamptz not null default now(),
  unique (school_id, trip_date, direction)
);
create index if not exists bus_trips_school_idx
  on public.bus_trips(school_id, trip_date desc);

alter table public.bus_trips enable row level security;

create policy "bus trips school read" on public.bus_trips
  for select to authenticated
  using (public.is_platform_owner() or school_id = public.my_school_id());

-- The registered driver / driver assistant (or the admin) records
-- a trip. The caller must be bus staff in this school.
create policy "bus trips staff insert" on public.bus_trips
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id()
        and exists (select 1 from public.bus_staff bs
                    join public.profiles p on p.teacher_id = bs.teacher_id
                    where bs.school_id = public.my_school_id() and p.id = auth.uid()))
  );

-- ---------------------------------------------------------------- 4. marks
create table if not exists public.bus_marks (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.bus_trips(id) on delete cascade,
  school_id uuid not null references public.schools(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  status text not null check (status in ('Picked up', 'Dropped')),
  marked_by uuid,
  marked_at timestamptz not null default now(),
  unique (trip_id, student_id)
);
create index if not exists bus_marks_trip_idx
  on public.bus_marks(trip_id, marked_at);
create index if not exists bus_marks_student_idx
  on public.bus_marks(student_id, marked_at desc);

alter table public.bus_marks enable row level security;

create policy "bus marks school read" on public.bus_marks
  for select to authenticated
  using (public.is_platform_owner() or school_id = public.my_school_id());

-- The registered driver / driver assistant (or the admin) marks a
-- pupil. Same bus-staff check as trips.
create policy "bus marks staff insert" on public.bus_marks
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id()
        and exists (select 1 from public.bus_staff bs
                    join public.profiles p on p.teacher_id = bs.teacher_id
                    where bs.school_id = public.my_school_id() and p.id = auth.uid()))
  );

create policy "bus marks staff update" on public.bus_marks
  for update to authenticated
  using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id()
        and exists (select 1 from public.bus_staff bs
                    join public.profiles p on p.teacher_id = bs.teacher_id
                    where bs.school_id = public.my_school_id() and p.id = auth.uid()))
  )
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id()
        and exists (select 1 from public.bus_staff bs
                    join public.profiles p on p.teacher_id = bs.teacher_id
                    where bs.school_id = public.my_school_id() and p.id = auth.uid()))
  );

-- ---------------------------------------------------------------- 5. reserve the route word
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
      'questionnaires', 'extra-lessons', 'bus'
    )
  );
