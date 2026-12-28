-- 0056: Staff attendance with GPS location clock-in (option 2,
-- user-approved 2026-12-28: location first, QR later).
-- Run AFTER 0054 (emergency alarms) and 0055 (timetable + duty
-- roster). Does NOT edit 0001-0055.
--
-- Model:
--   staff_attendance_settings - one row per school: resumption
--     time, grace minutes, closing time, absent flag time, the
--     school location (latitude/longitude) and allowed radius,
--     whether location is required, and allowed_methods so the
--     future QR method slots in without a schema change.
--   staff_attendance - one record per staff member per day.
--     Staff identity follows existing conventions: teacher_id
--     (teachers record, so the admin board lists every staff
--     member even without a login) plus profile_id (the login
--     that clocked in; a school admin without a teacher record
--     gets a profile-only record). method is 'location' or
--     'manual' now, 'qr' reserved for later.
--
-- Clock-in/out go through SECURITY DEFINER RPCs only. Staff have
-- no direct insert/update policy, so nobody can backdate their
-- own record: the timestamp is the database now(), the date is
-- the Africa/Lagos date, and the distance is worked out on the
-- server from the submitted coordinates against the saved school
-- location. Honest limit: submitted coordinates can be spoofed
-- by a determined user with a fake-GPS app - that is inherent to
-- phone GPS check-in and this migration does not claim otherwise.
--
-- GPS accuracy rule: a clock-in is accepted when
-- (distance - accuracy) is within the radius, so a weak indoor
-- fix does not lock real staff out. Records with accuracy worse
-- than 50 m are flagged low_accuracy for the admin board.
--
-- Staff may clock in at ANY time of day - resumption time and
-- grace only decide the On time / Late label, never block. The
-- only gates are: inside the radius (when location is required),
-- one record per day, active staff account, not marked on leave.
-- Clock-out is optional per school (clock_out_enabled, default
-- off): when off, the portal hides the button and the RPC
-- refuses clock-out; the clock-in record alone is complete.
-- The platform owner (super admin) can set a school's radius
-- from the Mother Board - the settings policies below already
-- allow is_platform_owner() insert/update on any school, same
-- settings row the school admin edits, last writer wins.
--
-- Avatar clock-in reminder: claim_clockin_reminders stamps
-- clockin_reminder_sent_on once per weekday after resumption +
-- grace and returns staff profile ids not yet clocked in (and
-- not on leave); the portal sends one bell + push per staff
-- member that day, worded from the school AI avatar.
--
-- Morning late/absent summary: no cron in this project, so it is
-- on-load like duty reminders. claim_staff_attendance_summary
-- atomically stamps morning_summary_sent_on (once per day) and
-- returns the late/absent names + admin profile ids; the portal
-- then sends bell + phone push. If nobody opens the portal after
-- the absent flag time, that day's summary does not send.

-- ------------------------------------------------------- settings
create table if not exists public.staff_attendance_settings (
  school_id uuid primary key references public.schools(id) on delete cascade,
  enabled boolean not null default true,
  resumption_time time not null default '07:30',
  grace_minutes int not null default 10 check (grace_minutes between 0 and 240),
  closing_time time,
  absent_flag_time time,
  latitude double precision check (latitude between -90 and 90),
  longitude double precision check (longitude between -180 and 180),
  radius_m int not null default 200 check (radius_m between 20 and 5000),
  location_required boolean not null default true,
  clock_out_enabled boolean not null default false,
  clockin_reminder_sent_on date,
  allowed_methods text[] not null default array['location', 'manual']
    check (
      cardinality(allowed_methods) > 0
      and allowed_methods <@ array['location', 'manual', 'qr']
    ),
  morning_summary_sent_on date,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------------- records
create table if not exists public.staff_attendance (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  teacher_id uuid references public.teachers(id) on delete cascade,
  profile_id uuid references public.profiles(id) on delete set null,
  attendance_date date not null,
  clock_in_at timestamptz,
  clock_out_at timestamptz,
  clock_in_latitude double precision,
  clock_in_longitude double precision,
  clock_in_distance_m int,
  clock_in_accuracy_m int,
  clock_out_latitude double precision,
  clock_out_longitude double precision,
  clock_out_distance_m int,
  clock_out_accuracy_m int,
  low_accuracy boolean not null default false,
  method text not null default 'location'
    check (method in ('location', 'manual', 'qr')),
  status text not null default 'on_time'
    check (status in ('on_time', 'late', 'on_leave', 'absent')),
  late_minutes int not null default 0 check (late_minutes >= 0),
  note text,
  admin_adjusted_by uuid references public.profiles(id) on delete set null,
  admin_adjusted_at timestamptz,
  admin_adjusted_reason text,
  created_at timestamptz not null default now(),
  check (teacher_id is not null or profile_id is not null),
  check (clock_out_at is null or clock_in_at is not null),
  check (clock_out_at is null or clock_out_at >= clock_in_at),
  check (admin_adjusted_by is null or nullif(btrim(admin_adjusted_reason), '') is not null)
);
-- One record per staff member per day (by teacher record, and by
-- login for profile-only records such as an admin with no teacher
-- record).
create unique index if not exists staff_attendance_teacher_day_idx
  on public.staff_attendance (school_id, teacher_id, attendance_date)
  where teacher_id is not null;
create unique index if not exists staff_attendance_profile_day_idx
  on public.staff_attendance (school_id, profile_id, attendance_date)
  where profile_id is not null;
create index if not exists staff_attendance_school_date_idx
  on public.staff_attendance (school_id, attendance_date);

-- ------------------------------------------------------- distance helper
create or replace function public.staff_distance_m(
  p_lat1 double precision, p_lng1 double precision,
  p_lat2 double precision, p_lng2 double precision
)
returns double precision
language sql immutable as $$
  select 6371000 * 2 * asin(sqrt(
    power(sin(radians(p_lat2 - p_lat1) / 2), 2)
    + cos(radians(p_lat1)) * cos(radians(p_lat2))
      * power(sin(radians(p_lng2 - p_lng1) / 2), 2)
  ));
$$;

-- ------------------------------------------------------- RLS
alter table public.staff_attendance_settings enable row level security;
alter table public.staff_attendance enable row level security;

-- Settings: school members read (staff need resumption time and
-- radius), admin writes.
drop policy if exists "staff attendance settings school read" on public.staff_attendance_settings;
create policy "staff attendance settings school read" on public.staff_attendance_settings
  for select to authenticated using (
    public.is_platform_owner()
    or school_id = public.my_school_id()
    or school_id = any (public.manager_school_ids())
  );
drop policy if exists "staff attendance settings admin insert" on public.staff_attendance_settings;
create policy "staff attendance settings admin insert" on public.staff_attendance_settings
  for insert to authenticated with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );
drop policy if exists "staff attendance settings admin update" on public.staff_attendance_settings;
create policy "staff attendance settings admin update" on public.staff_attendance_settings
  for update to authenticated using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  ) with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

-- Records: staff read their own; admin (own school), owner and
-- manager read the school. Only admin/owner write directly
-- (manual adjust, leave marking, with a reason). Staff clock-in
-- and clock-out go through the RPCs below - no staff insert or
-- update policy, so no backdating.
drop policy if exists "staff attendance read" on public.staff_attendance;
create policy "staff attendance read" on public.staff_attendance
  for select to authenticated using (
    public.is_platform_owner()
    or school_id = any (public.manager_school_ids())
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or (school_id = public.my_school_id()
        and (profile_id = auth.uid() or teacher_id = public.my_teacher_id()))
  );
drop policy if exists "staff attendance admin insert" on public.staff_attendance;
create policy "staff attendance admin insert" on public.staff_attendance
  for insert to authenticated with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );
drop policy if exists "staff attendance admin update" on public.staff_attendance;
create policy "staff attendance admin update" on public.staff_attendance
  for update to authenticated using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  ) with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );
drop policy if exists "staff attendance admin delete" on public.staff_attendance;
create policy "staff attendance admin delete" on public.staff_attendance
  for delete to authenticated using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

-- ------------------------------------------------------- clock RPCs
-- Shared location check. Returns the distance in metres (null
-- when location is not required and no coordinates were sent).
-- Raises plain-language errors the portal shows as-is.
create or replace function public.staff_attendance_check_location(
  p_settings public.staff_attendance_settings,
  p_lat double precision,
  p_lng double precision,
  p_accuracy double precision
)
returns int
language plpgsql stable set search_path = public as $$
declare
  v_distance double precision;
begin
  if p_settings.location_required then
    if p_settings.latitude is null or p_settings.longitude is null then
      raise exception 'The school location is not set yet. Ask your school admin to set it under Staff Attendance.';
    end if;
    if p_lat is null or p_lng is null then
      raise exception 'Your location could not be read. Turn on location for this app and try again.';
    end if;
  end if;
  if p_lat is null or p_lng is null
     or p_settings.latitude is null or p_settings.longitude is null then
    return null;
  end if;
  v_distance := public.staff_distance_m(
    p_settings.latitude, p_settings.longitude, p_lat, p_lng
  );
  -- Accept when distance minus GPS accuracy is within the radius.
  if p_settings.location_required
     and v_distance - coalesce(p_accuracy, 0) > p_settings.radius_m then
    raise exception 'You are about % m from school, outside the % m clock-in area. Move closer to school and try again.',
      round(v_distance)::int, p_settings.radius_m;
  end if;
  return round(v_distance)::int;
end;
$$;

create or replace function public.staff_clock_in(
  p_lat double precision default null,
  p_lng double precision default null,
  p_accuracy double precision default null
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles%rowtype;
  v_settings public.staff_attendance_settings%rowtype;
  v_today date := (now() at time zone 'Africa/Lagos')::date;
  v_now_lagos timestamp := now() at time zone 'Africa/Lagos';
  v_distance int;
  v_method text;
  v_status text;
  v_late int := 0;
  v_existing public.staff_attendance%rowtype;
  v_row public.staff_attendance%rowtype;
begin
  select * into v_profile from public.profiles where id = auth.uid();
  if v_profile.id is null or v_profile.school_id is null
     or v_profile.role not in ('teacher', 'school_admin') then
    raise exception 'Only staff can clock in.';
  end if;
  if coalesce(v_profile.status, 'Active') <> 'Active' then
    raise exception 'Your account is not active yet, so you cannot clock in.';
  end if;
  select * into v_settings from public.staff_attendance_settings
    where school_id = v_profile.school_id;
  if v_settings.school_id is null then
    raise exception 'Staff attendance is not set up yet. Ask your school admin to set it up under Staff Attendance.';
  end if;
  if not v_settings.enabled then
    raise exception 'Staff attendance is switched off for your school.';
  end if;
  v_method := case when p_lat is not null and p_lng is not null
                   then 'location' else 'manual' end;
  if not (v_method = any (v_settings.allowed_methods)) then
    raise exception 'This clock-in method is not allowed for your school.';
  end if;
  v_distance := public.staff_attendance_check_location(
    v_settings, p_lat, p_lng, p_accuracy
  );
  if v_now_lagos::time > v_settings.resumption_time
       + make_interval(mins => v_settings.grace_minutes) then
    v_status := 'late';
    v_late := greatest(0, floor(extract(epoch from
      (v_now_lagos - (v_today + v_settings.resumption_time))) / 60)::int);
  else
    v_status := 'on_time';
  end if;

  select * into v_existing from public.staff_attendance
    where school_id = v_profile.school_id
      and attendance_date = v_today
      and (profile_id = v_profile.id
           or (v_profile.teacher_id is not null
               and teacher_id = v_profile.teacher_id))
    limit 1;
  begin
  if v_existing.id is not null then
    if v_existing.status = 'on_leave' then
      raise exception 'You are marked on leave today. If that is wrong, ask your school admin to change it.';
    end if;
    if v_existing.clock_in_at is not null then
      raise exception 'You already clocked in today at %.',
        to_char(v_existing.clock_in_at at time zone 'Africa/Lagos', 'HH24:MI');
    end if;
    -- Admin pre-marked absent/manual with no clock-in: fill it in.
    update public.staff_attendance set
      profile_id = v_profile.id,
      teacher_id = coalesce(teacher_id, v_profile.teacher_id),
      clock_in_at = now(),
      clock_in_latitude = p_lat,
      clock_in_longitude = p_lng,
      clock_in_distance_m = v_distance,
      clock_in_accuracy_m = round(p_accuracy)::int,
      low_accuracy = coalesce(p_accuracy, 0) > 50,
      method = v_method,
      status = v_status,
      late_minutes = v_late
    where id = v_existing.id
    returning * into v_row;
  else
    insert into public.staff_attendance (
      school_id, teacher_id, profile_id, attendance_date,
      clock_in_at, clock_in_latitude, clock_in_longitude,
      clock_in_distance_m, clock_in_accuracy_m, low_accuracy,
      method, status, late_minutes
    ) values (
      v_profile.school_id, v_profile.teacher_id, v_profile.id, v_today,
      now(), p_lat, p_lng, v_distance, round(p_accuracy)::int,
      coalesce(p_accuracy, 0) > 50, v_method, v_status, v_late
    )
    returning * into v_row;
  end if;
  exception when unique_violation then
    raise exception 'You already have an attendance record today. Ask your school admin to check the board.';
  end;
  return to_jsonb(v_row);
end;
$$;

create or replace function public.staff_clock_out(
  p_lat double precision default null,
  p_lng double precision default null,
  p_accuracy double precision default null
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles%rowtype;
  v_settings public.staff_attendance_settings%rowtype;
  v_today date := (now() at time zone 'Africa/Lagos')::date;
  v_distance int;
  v_existing public.staff_attendance%rowtype;
  v_row public.staff_attendance%rowtype;
begin
  select * into v_profile from public.profiles where id = auth.uid();
  if v_profile.id is null or v_profile.school_id is null
     or v_profile.role not in ('teacher', 'school_admin') then
    raise exception 'Only staff can clock out.';
  end if;
  select * into v_settings from public.staff_attendance_settings
    where school_id = v_profile.school_id;
  if v_settings.school_id is null then
    raise exception 'Staff attendance is not set up yet. Ask your school admin to set it up under Staff Attendance.';
  end if;
  if not v_settings.enabled then
    raise exception 'Staff attendance is switched off for your school.';
  end if;
  if not v_settings.clock_out_enabled then
    raise exception 'Clock-out is not switched on for your school. Your clock-in record is complete.';
  end if;
  select * into v_existing from public.staff_attendance
    where school_id = v_profile.school_id
      and attendance_date = v_today
      and (profile_id = v_profile.id
           or (v_profile.teacher_id is not null
               and teacher_id = v_profile.teacher_id))
    limit 1;
  if v_existing.id is null or v_existing.clock_in_at is null then
    raise exception 'You have not clocked in today, so there is nothing to clock out.';
  end if;
  if v_existing.clock_out_at is not null then
    raise exception 'You already clocked out today at %.',
      to_char(v_existing.clock_out_at at time zone 'Africa/Lagos', 'HH24:MI');
  end if;
  v_distance := public.staff_attendance_check_location(
    v_settings, p_lat, p_lng, p_accuracy
  );
  update public.staff_attendance set
    clock_out_at = now(),
    clock_out_latitude = p_lat,
    clock_out_longitude = p_lng,
    clock_out_distance_m = v_distance,
    clock_out_accuracy_m = round(p_accuracy)::int,
    low_accuracy = low_accuracy or coalesce(p_accuracy, 0) > 50
  where id = v_existing.id
  returning * into v_row;
  return to_jsonb(v_row);
end;
$$;

-- Helpers are internal only - not callable as RPCs.
revoke execute on function public.staff_distance_m(double precision, double precision, double precision, double precision) from public, anon, authenticated;
revoke execute on function public.staff_attendance_check_location(public.staff_attendance_settings, double precision, double precision, double precision) from public, anon, authenticated;

grant execute on function public.staff_clock_in(double precision, double precision, double precision) to authenticated;
grant execute on function public.staff_clock_out(double precision, double precision, double precision) to authenticated;

-- ------------------------------------------------------- morning summary claim
-- On-load, once per weekday after the absent flag time. Returns
-- claimed=false when it is too early, already sent today, not a
-- weekday (Mon-Fri), or attendance is off/not set up. When
-- claimed=true the caller sends bell + push to admin_ids.
create or replace function public.claim_staff_attendance_summary(
  p_school_id uuid
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_settings public.staff_attendance_settings%rowtype;
  v_today date := (now() at time zone 'Africa/Lagos')::date;
  v_now_lagos timestamp := now() at time zone 'Africa/Lagos';
  v_claimed uuid;
  v_late text[];
  v_absent text[];
  v_admins uuid[];
begin
  if not (
    public.is_platform_owner()
    or (public.my_school_id() = p_school_id
        and public.my_role() in ('teacher', 'school_admin'))
  ) then
    return jsonb_build_object('claimed', false);
  end if;
  select * into v_settings from public.staff_attendance_settings
    where school_id = p_school_id;
  if v_settings.school_id is null or not v_settings.enabled
     or v_settings.absent_flag_time is null
     or extract(isodow from v_today) > 5
     or v_now_lagos::time < v_settings.absent_flag_time then
    return jsonb_build_object('claimed', false);
  end if;
  update public.staff_attendance_settings
    set morning_summary_sent_on = v_today
    where school_id = p_school_id
      and morning_summary_sent_on is distinct from v_today
    returning school_id into v_claimed;
  if v_claimed is null then
    return jsonb_build_object('claimed', false);
  end if;

  select array_agg(name order by name) into v_late from (
    select coalesce(
             nullif(btrim(t.first_name || ' ' || t.last_name), ''),
             p.display_name, 'A staff member') as name
    from public.staff_attendance a
    left join public.teachers t on t.id = a.teacher_id
    left join public.profiles p on p.id = a.profile_id
    where a.school_id = p_school_id
      and a.attendance_date = v_today
      and a.status = 'late'
  ) s;
  select array_agg(name order by name) into v_absent from (
    select btrim(t.first_name || ' ' || t.last_name) as name
    from public.teachers t
    where t.school_id = p_school_id
      and not exists (
        select 1 from public.staff_attendance a
        where a.school_id = p_school_id
          and a.attendance_date = v_today
          and a.teacher_id = t.id
          and (a.clock_in_at is not null or a.status = 'on_leave')
      )
  ) s;
  select array_agg(id) into v_admins from public.profiles
    where school_id = p_school_id
      and role = 'school_admin'
      and status = 'Active';

  return jsonb_build_object(
    'claimed', true,
    'date', v_today,
    'late', coalesce(to_jsonb(v_late), '[]'::jsonb),
    'absent', coalesce(to_jsonb(v_absent), '[]'::jsonb),
    'admin_ids', coalesce(to_jsonb(v_admins), '[]'::jsonb)
  );
end;
$$;

grant execute on function public.claim_staff_attendance_summary(uuid) to authenticated;

-- ------------------------------------------------------- avatar clock-in reminder claim
-- On-load, once per weekday at/after resumption + grace. Returns
-- claimed=false when too early, already sent today, weekend, or
-- attendance off/not set up. Saturday: only when the school
-- timetable Saturday setting (migration 0055) is on - checked
-- defensively so this still works if 0055 has not run.
create or replace function public.claim_clockin_reminders(
  p_school_id uuid
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_settings public.staff_attendance_settings%rowtype;
  v_today date := (now() at time zone 'Africa/Lagos')::date;
  v_now_lagos timestamp := now() at time zone 'Africa/Lagos';
  v_claimed uuid;
  v_recipients uuid[];
  v_avatar text;
  v_school_name text;
  v_saturday boolean := false;
begin
  if not (
    public.is_platform_owner()
    or (public.my_school_id() = p_school_id
        and public.my_role() in ('teacher', 'school_admin'))
  ) then
    return jsonb_build_object('claimed', false);
  end if;
  select * into v_settings from public.staff_attendance_settings
    where school_id = p_school_id;
  if v_settings.school_id is null or not v_settings.enabled
     or extract(isodow from v_today) = 7
     or v_now_lagos::time < v_settings.resumption_time
          + make_interval(mins => v_settings.grace_minutes) then
    return jsonb_build_object('claimed', false);
  end if;
  if extract(isodow from v_today) = 6 then
    begin
      execute 'select coalesce((select saturday from public.timetable_settings where school_id = $1), false)'
        into v_saturday using p_school_id;
    exception when undefined_table then
      v_saturday := false;
    end;
    if not v_saturday then
      return jsonb_build_object('claimed', false);
    end if;
  end if;
  update public.staff_attendance_settings
    set clockin_reminder_sent_on = v_today
    where school_id = p_school_id
      and clockin_reminder_sent_on is distinct from v_today
    returning school_id into v_claimed;
  if v_claimed is null then
    return jsonb_build_object('claimed', false);
  end if;
  select array_agg(p.id) into v_recipients
  from public.profiles p
  where p.school_id = p_school_id
    and p.role in ('teacher', 'school_admin')
    and p.status = 'Active'
    and not exists (
      select 1 from public.staff_attendance a
      where a.school_id = p_school_id
        and a.attendance_date = v_today
        and (a.profile_id = p.id
             or (p.teacher_id is not null and a.teacher_id = p.teacher_id))
        and (a.clock_in_at is not null or a.status = 'on_leave')
    );
  select ai_avatar, name into v_avatar, v_school_name
    from public.schools where id = p_school_id;
  return jsonb_build_object(
    'claimed', true,
    'date', v_today,
    'recipient_ids', coalesce(to_jsonb(v_recipients), '[]'::jsonb),
    'ai_avatar', v_avatar,
    'school_name', v_school_name,
    'resumption_time', to_char(v_settings.resumption_time, 'HH24:MI')
  );
end;
$$;

grant execute on function public.claim_clockin_reminders(uuid) to authenticated;

-- ------------------------------------------------------- reserve route word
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
      'timetable', 'duty-roster', 'staff-attendance'
    )
  );
