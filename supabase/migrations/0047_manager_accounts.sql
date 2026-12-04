-- Digital SchoolVerse - migration 0047: manager accounts
--
--   The platform owner can now create manager accounts that work
--   directly under them and manage designated schools (2026-12-04).
--   A manager sees only the schools the owner assigned them - never
--   another school - and has no owner-only powers (no creating
--   schools, no plan changes, no deleting schools, no avatar/colour/
--   web-address changes, no Mother Board Schools/Plans/Analytics/
--   Logins/Managers pages).
--
--   What it does:
--   1. `profiles.role` gains 'manager'; a manager, like the platform
--      owner, has no single school_id (their schools live in
--      manager_schools instead), so the school_id check allows both.
--   2. `public.manager_schools` - one row per manager per school.
--      A row with school_id NULL means "all schools" (so a manager
--      set to all schools keeps seeing schools created later too).
--   3. `public.is_manager()` and `public.manager_school_ids()`
--      (SECURITY DEFINER) - the RLS helpers for manager reads.
--   4. Read access for managers to their designated schools' data:
--      the schools row itself, the 26 school-scoped tables from
--      migration 0002, and invites (read + insert, so a manager can
--      generate logins for their schools). Managers get no write
--      access to school data - the school control page hides the
--      owner-only controls for them, and RLS blocks the rest.
--   5. `public.create_manager(p_email, p_name, p_school_ids,
--      p_all_schools)` - SECURITY DEFINER, owner-only. Creates the
--      manager's profile row (the auth account is created first by
--      the owner in the app, same throwaway-client flow as a school
--      admin) and the assignments in one transaction.
--
--   No password is stored or read here. No email is sent here.

-- ---------------------------------------------------------------- 1. manager role
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles
  add constraint profiles_role_check
  check (role in ('platform_owner', 'manager', 'school_admin', 'teacher', 'student', 'parent'));

-- The school_id check (platform owner has no school; every other
-- role must belong to one) - drop it by definition, not by name,
-- then re-add it with managers allowed a null school_id too.
do $$
declare c text;
begin
  select conname into c from pg_constraint
    where conrelid = 'public.profiles'::regclass and contype = 'c'
      and lower(pg_get_constraintdef(oid)) like '%school_id is not null%';
  if c is not null then
    execute format('alter table public.profiles drop constraint %I', c);
  end if;
end $$;
alter table public.profiles
  add constraint profiles_school_check
  check (role in ('platform_owner', 'manager') or school_id is not null);

-- ---------------------------------------------------------------- 2. manager_schools
create table if not exists public.manager_schools (
  id uuid primary key default gen_random_uuid(),
  manager_id uuid not null references public.profiles(id) on delete cascade,
  -- Null school_id = all schools (current and future).
  school_id uuid references public.schools(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
-- One assignment per school, and at most one "all schools" row.
create unique index if not exists manager_schools_one_idx
  on public.manager_schools(manager_id, school_id) where school_id is not null;
create unique index if not exists manager_schools_all_idx
  on public.manager_schools(manager_id) where school_id is null;

alter table public.manager_schools enable row level security;
create policy "manager_schools read owner or own" on public.manager_schools
  for select to authenticated
  using (public.is_platform_owner() or manager_id = auth.uid());
create policy "manager_schools write owner only" on public.manager_schools
  for all to authenticated
  using (public.is_platform_owner())
  with check (public.is_platform_owner());

-- ---------------------------------------------------------------- 3. helpers
create or replace function public.is_manager()
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'manager'
  );
$$;

create or replace function public.manager_school_ids()
returns uuid[]
language sql stable security definer set search_path = public as $$
  select case
    when exists (
      select 1 from public.manager_schools
      where manager_id = auth.uid() and school_id is null
    ) then coalesce((select array_agg(id) from public.schools), '{}'::uuid[])
    else coalesce((
      select array_agg(school_id) from public.manager_schools
      where manager_id = auth.uid()
    ), '{}'::uuid[])
  end;
$$;

-- ---------------------------------------------------------------- 4. manager read access
-- The school row itself.
drop policy if exists "schools read owner or own" on public.schools;
create policy "schools read owner or own" on public.schools
  for select to authenticated
  using (
    public.is_platform_owner()
    or id = public.my_school_id()
    or id = any(public.manager_school_ids())
  );

-- The 26 school-scoped tables from migration 0002: read only, for
-- the manager's designated schools. Only policies that still exist
-- are replaced, so later migrations are never clobbered.
do $$
declare t text;
begin
  for t in select unnest(array[
    'branches', 'terms', 'classes', 'subjects', 'teachers', 'students',
    'parents', 'attendance_records', 'score_records', 'fee_bills',
    'fee_payments', 'fee_online_payments', 'complaints',
    'homework_assignments', 'timetable_slots', 'announcements',
    'message_threads', 'admission_applications', 'ai_drafts',
    'cbt_tests', 'parent_alerts', 'weekly_summaries', 'bus_routes',
    'clinic_visits', 'discipline_records', 'report_card_templates'
  ]) loop
    if exists (select 1 from pg_tables where schemaname = 'public' and tablename = t)
      and exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = 'school read') then
      execute format('drop policy "school read" on %I', t);
      execute format(
        'create policy "school read" on %I for select to authenticated '
        'using (public.is_platform_owner() or school_id = public.my_school_id() '
        'or school_id = any(public.manager_school_ids()))', t);
    end if;
  end loop;
end $$;

-- Invites: a manager reads and creates invites for their schools
-- (so they can generate logins there, like a school admin).
drop policy if exists "invites read owner school or self" on public.invites;
create policy "invites read owner school or self" on public.invites
  for select to authenticated
  using (
    public.is_platform_owner()
    or school_id = public.my_school_id()
    or school_id = any(public.manager_school_ids())
    or email = (auth.jwt() ->> 'email')
  );
drop policy if exists "invites insert owner or school admin" on public.invites;
create policy "invites insert owner or school admin" on public.invites
  for insert to authenticated
  with check (
    public.is_platform_owner()
    or (school_id = public.my_school_id() and public.my_role() = 'school_admin')
    or school_id = any(public.manager_school_ids())
  );

-- ---------------------------------------------------------------- 5. create_manager RPC
create or replace function public.create_manager(
  p_email text,
  p_name text,
  p_school_ids uuid[],
  p_all_schools boolean
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid;
  v_sid uuid;
begin
  if not public.is_platform_owner() then
    return jsonb_build_object('ok', false, 'error', 'Only the platform owner can create a manager.');
  end if;
  select id into v_uid from auth.users
    where lower(email) = lower(btrim(p_email));
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'No login exists for that email yet - create the login first, then try again.');
  end if;
  if exists (select 1 from public.profiles where id = v_uid) then
    return jsonb_build_object('ok', false, 'error', 'That email already has a profile.');
  end if;
  insert into public.profiles (id, email, display_name, role, school_id, status)
    values (v_uid, lower(btrim(p_email)), nullif(btrim(p_name), ''), 'manager', null, 'Active');
  if coalesce(p_all_schools, false) then
    insert into public.manager_schools (manager_id, school_id, created_by)
      values (v_uid, null, auth.uid())
      on conflict do nothing;
  elsif p_school_ids is not null then
    foreach v_sid in array p_school_ids loop
      insert into public.manager_schools (manager_id, school_id, created_by)
        values (v_uid, v_sid, auth.uid())
        on conflict do nothing;
    end loop;
  end if;
  return jsonb_build_object('ok', true, 'error', null);
end;
$$;

grant execute on function public.create_manager(text, text, uuid[], boolean) to authenticated;
grant execute on function public.is_manager() to authenticated;
grant execute on function public.manager_school_ids() to authenticated;
