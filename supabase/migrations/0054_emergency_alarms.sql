-- Digital SchoolVerse - migration 0054: emergency alarm broadcast
-- Run in the Supabase SQL editor AFTER 0053_push_subscriptions.sql.
-- This migration does NOT edit 0001-0053.
--
-- A school admin can broadcast an emergency alarm to everyone in
-- the school. The alarm row is the record: signed-in users poll
-- for an active, unacknowledged alarm in their school and show a
-- full-screen overlay with a siren until they acknowledge it. The
-- bell history + phone push reuse the existing notifications path
-- (notify_recipients 0027 + push 0053), so no new send machinery.
--
-- Rules:
--   - Only a school admin (own school) or the platform owner can
--     create or end an alarm.
--   - School members can read alarms for their own school.
--   - A user records only their own acknowledgement; the school
--     admin (or owner) can read acknowledgements to see the count.
--   - Alarms expire on their own after 30 minutes (expires_at);
--     ending one early sets ended_at.

create table if not exists public.emergency_alarms (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  title text not null,
  message text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '30 minutes'),
  ended_at timestamptz
);
create index if not exists emergency_alarms_school_idx
  on public.emergency_alarms(school_id, created_at desc);

create table if not exists public.alarm_acknowledgements (
  id uuid primary key default gen_random_uuid(),
  alarm_id uuid not null references public.emergency_alarms(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  acked_at timestamptz not null default now(),
  unique (alarm_id, profile_id)
);
create index if not exists alarm_ack_alarm_idx
  on public.alarm_acknowledgements(alarm_id);

alter table public.emergency_alarms enable row level security;
alter table public.alarm_acknowledgements enable row level security;

drop policy if exists "emergency alarms read" on public.emergency_alarms;
create policy "emergency alarms read" on public.emergency_alarms
  for select to authenticated
  using (
    public.is_platform_owner()
    or school_id = public.my_school_id()
  );

drop policy if exists "emergency alarms admin insert" on public.emergency_alarms;
create policy "emergency alarms admin insert" on public.emergency_alarms
  for insert to authenticated
  with check (
    sender_id = auth.uid()
    and (
      public.is_platform_owner()
      or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    )
  );

drop policy if exists "emergency alarms admin update" on public.emergency_alarms;
create policy "emergency alarms admin update" on public.emergency_alarms
  for update to authenticated
  using (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  )
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
  );

drop policy if exists "alarm ack read" on public.alarm_acknowledgements;
create policy "alarm ack read" on public.alarm_acknowledgements
  for select to authenticated
  using (
    profile_id = auth.uid()
    or public.is_platform_owner()
    or (
      public.my_role() = 'school_admin'
      and exists (
        select 1 from public.emergency_alarms a
        where a.id = alarm_id and a.school_id = public.my_school_id()
      )
    )
  );

drop policy if exists "alarm ack insert own" on public.alarm_acknowledgements;
create policy "alarm ack insert own" on public.alarm_acknowledgements
  for insert to authenticated
  with check (
    profile_id = auth.uid()
    and exists (
      select 1 from public.emergency_alarms a
      where a.id = alarm_id
        and (a.school_id = public.my_school_id() or public.is_platform_owner())
    )
  );
