-- 0055: Timetable builder + Duty roster (user-approved model 2026-12-28).
-- Run AFTER 0054 (emergency alarms). Does NOT edit 0001-0054.
--
-- Timetable: admin defines periods once per school (timetable_periods),
-- Saturday toggle per school (timetable_settings), lessons stay in the
-- existing timetable_slots table (0001) extended with slot_type + label
-- and Saturday (day 6). Clash safety at DB level: one teacher and one
-- room per day/period school-wide (partial unique indexes).
-- Teacher write: a teacher may insert/update/delete only slots where
-- teacher_id is their own teacher record.
--
-- Duty roster: duty_types (admin-created), duty_assignments (one duty
-- occurrence), duty_assignment_staff (assigned staff + Seen ack +
-- reminder claim stamps), duty_swap_requests (teacher asks, admin decides).
-- Reminders are on-load (no cron in this project): whoever opens the
-- portal first claims the reminder stamp, then sends bell + push.

-- ------------------------------------------------------- timetable periods
create table if not exists public.timetable_periods (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  period int not null check (period between 1 and 20),
  name text not null default '',
  start_time time,
  end_time time,
  kind text not null default 'Lesson'
    check (kind in ('Lesson', 'Break', 'Assembly', 'Games', 'Free')),
  created_at timestamptz not null default now(),
  unique (school_id, period)
);
create index if not exists timetable_periods_school_idx
  on public.timetable_periods (school_id);

create table if not exists public.timetable_settings (
  school_id uuid primary key references public.schools(id) on delete cascade,
  saturday boolean not null default false,
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------------- extend slots
alter table public.timetable_slots
  add column if not exists slot_type text not null default 'Lesson';
alter table public.timetable_slots
  add column if not exists label text;
alter table public.timetable_slots
  drop constraint if exists timetable_slots_day_of_week_check;
alter table public.timetable_slots
  add constraint timetable_slots_day_of_week_check
  check (day_of_week between 1 and 6);
alter table public.timetable_slots
  drop constraint if exists timetable_slots_slot_type_check;
alter table public.timetable_slots
  add constraint timetable_slots_slot_type_check
  check (slot_type in ('Lesson', 'Break', 'Assembly', 'Games', 'Free'));

-- Clash guards: same teacher / same room, same day+period, school-wide.
create unique index if not exists timetable_slots_teacher_clash_idx
  on public.timetable_slots (school_id, day_of_week, period, teacher_id)
  where teacher_id is not null;
create unique index if not exists timetable_slots_room_clash_idx
  on public.timetable_slots (school_id, day_of_week, period, lower(room))
  where room is not null and btrim(room) <> '';

-- ------------------------------------------------------- duty roster tables
create table if not exists public.duty_types (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  name text not null,
  default_start time,
  default_end time,
  created_at timestamptz not null default now(),
  unique (school_id, name)
);
create index if not exists duty_types_school_idx
  on public.duty_types (school_id);

create table if not exists public.duty_assignments (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  duty_type_id uuid not null references public.duty_types(id) on delete cascade,
  duty_date date not null,
  start_time time,
  end_time time,
  location text,
  note text,
  repeat_group uuid,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists duty_assignments_school_date_idx
  on public.duty_assignments (school_id, duty_date);

create table if not exists public.duty_assignment_staff (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.duty_assignments(id) on delete cascade,
  school_id uuid not null references public.schools(id) on delete cascade,
  teacher_id uuid not null references public.teachers(id) on delete cascade,
  profile_id uuid,
  acked_at timestamptz,
  reminded_evening_at timestamptz,
  reminded_hour_at timestamptz,
  created_at timestamptz not null default now(),
  unique (assignment_id, teacher_id)
);
create index if not exists duty_assignment_staff_teacher_idx
  on public.duty_assignment_staff (school_id, teacher_id);

create table if not exists public.duty_swap_requests (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  assignment_id uuid not null references public.duty_assignments(id) on delete cascade,
  requester_teacher_id uuid not null references public.teachers(id) on delete cascade,
  target_teacher_id uuid references public.teachers(id) on delete set null,
  reason text,
  status text not null default 'Pending'
    check (status in ('Pending', 'Approved', 'Declined')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists duty_swap_requests_school_idx
  on public.duty_swap_requests (school_id, status);

-- ------------------------------------------------------- RLS
alter table public.timetable_periods enable row level security;
alter table public.timetable_settings enable row level security;
alter table public.duty_types enable row level security;
alter table public.duty_assignments enable row level security;
alter table public.duty_assignment_staff enable row level security;
alter table public.duty_swap_requests enable row level security;

-- Periods + settings: school reads, admin writes.
drop policy if exists "timetable periods school read" on public.timetable_periods;
create policy "timetable periods school read" on public.timetable_periods
  for select to authenticated using (
    public.is_platform_owner()
    or school_id = public.my_school_id()
    or school_id = any (public.manager_school_ids())
  );
drop policy if exists "timetable periods admin insert" on public.timetable_periods;
create policy "timetable periods admin insert" on public.timetable_periods
  for insert to authenticated with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );
drop policy if exists "timetable periods admin update" on public.timetable_periods;
create policy "timetable periods admin update" on public.timetable_periods
  for update to authenticated using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  ) with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );
drop policy if exists "timetable periods admin delete" on public.timetable_periods;
create policy "timetable periods admin delete" on public.timetable_periods
  for delete to authenticated using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

drop policy if exists "timetable settings school read" on public.timetable_settings;
create policy "timetable settings school read" on public.timetable_settings
  for select to authenticated using (
    public.is_platform_owner()
    or school_id = public.my_school_id()
    or school_id = any (public.manager_school_ids())
  );
drop policy if exists "timetable settings admin insert" on public.timetable_settings;
create policy "timetable settings admin insert" on public.timetable_settings
  for insert to authenticated with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );
drop policy if exists "timetable settings admin update" on public.timetable_settings;
create policy "timetable settings admin update" on public.timetable_settings
  for update to authenticated using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  ) with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

-- Slots: teacher writes own lessons only (admin policies from 0002 stay).
drop policy if exists "timetable slots teacher insert own" on public.timetable_slots;
create policy "timetable slots teacher insert own" on public.timetable_slots
  for insert to authenticated with check (
    school_id = public.my_school_id()
    and public.my_role() = 'teacher'
    and teacher_id = public.my_teacher_id()
  );
drop policy if exists "timetable slots teacher update own" on public.timetable_slots;
create policy "timetable slots teacher update own" on public.timetable_slots
  for update to authenticated using (
    school_id = public.my_school_id()
    and public.my_role() = 'teacher'
    and teacher_id = public.my_teacher_id()
  ) with check (
    school_id = public.my_school_id()
    and public.my_role() = 'teacher'
    and teacher_id = public.my_teacher_id()
  );
drop policy if exists "timetable slots teacher delete own" on public.timetable_slots;
create policy "timetable slots teacher delete own" on public.timetable_slots
  for delete to authenticated using (
    school_id = public.my_school_id()
    and public.my_role() = 'teacher'
    and teacher_id = public.my_teacher_id()
  );

-- Duty types + assignments: school staff read, admin writes.
drop policy if exists "duty types school read" on public.duty_types;
create policy "duty types school read" on public.duty_types
  for select to authenticated using (
    public.is_platform_owner()
    or school_id = public.my_school_id()
    or school_id = any (public.manager_school_ids())
  );
drop policy if exists "duty types admin insert" on public.duty_types;
create policy "duty types admin insert" on public.duty_types
  for insert to authenticated with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );
drop policy if exists "duty types admin update" on public.duty_types;
create policy "duty types admin update" on public.duty_types
  for update to authenticated using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  ) with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );
drop policy if exists "duty types admin delete" on public.duty_types;
create policy "duty types admin delete" on public.duty_types
  for delete to authenticated using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

drop policy if exists "duty assignments school read" on public.duty_assignments;
create policy "duty assignments school read" on public.duty_assignments
  for select to authenticated using (
    public.is_platform_owner()
    or school_id = public.my_school_id()
    or school_id = any (public.manager_school_ids())
  );
drop policy if exists "duty assignments admin insert" on public.duty_assignments;
create policy "duty assignments admin insert" on public.duty_assignments
  for insert to authenticated with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );
drop policy if exists "duty assignments admin update" on public.duty_assignments;
create policy "duty assignments admin update" on public.duty_assignments
  for update to authenticated using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  ) with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );
drop policy if exists "duty assignments admin delete" on public.duty_assignments;
create policy "duty assignments admin delete" on public.duty_assignments
  for delete to authenticated using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

-- Assigned staff: admin full; teacher reads own + acks own + claims
-- reminder stamps for school rows (on-load reminder sender).
drop policy if exists "duty staff school read" on public.duty_assignment_staff;
create policy "duty staff school read" on public.duty_assignment_staff
  for select to authenticated using (
    public.is_platform_owner()
    or school_id = public.my_school_id()
    or school_id = any (public.manager_school_ids())
  );
drop policy if exists "duty staff admin insert" on public.duty_assignment_staff;
create policy "duty staff admin insert" on public.duty_assignment_staff
  for insert to authenticated with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );
drop policy if exists "duty staff update" on public.duty_assignment_staff;
create policy "duty staff update" on public.duty_assignment_staff
  for update to authenticated using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id() and teacher_id = public.my_teacher_id())
    or (school_id = public.my_school_id() and public.my_role() in ('teacher', 'school_admin'))
  ) with check (
    public.is_platform_owner()
    or school_id = public.my_school_id()
  );
drop policy if exists "duty staff admin delete" on public.duty_assignment_staff;
create policy "duty staff admin delete" on public.duty_assignment_staff
  for delete to authenticated using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

-- Swap requests: teacher creates own, admin decides, school reads.
drop policy if exists "duty swaps school read" on public.duty_swap_requests;
create policy "duty swaps school read" on public.duty_swap_requests
  for select to authenticated using (
    public.is_platform_owner()
    or school_id = public.my_school_id()
    or school_id = any (public.manager_school_ids())
  );
drop policy if exists "duty swaps teacher insert" on public.duty_swap_requests;
create policy "duty swaps teacher insert" on public.duty_swap_requests
  for insert to authenticated with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id()
        and public.my_role() = 'teacher'
        and requester_teacher_id = public.my_teacher_id())
  );
drop policy if exists "duty swaps admin update" on public.duty_swap_requests;
create policy "duty swaps admin update" on public.duty_swap_requests
  for update to authenticated using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  ) with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );
drop policy if exists "duty swaps admin delete" on public.duty_swap_requests;
create policy "duty swaps admin delete" on public.duty_swap_requests
  for delete to authenticated using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

-- ------------------------------------------------------- reserve route words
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
      'questionnaires', 'extra-lessons', 'bus', 'weekly-summaries',
      'timetable', 'duty-roster'
    )
  );
