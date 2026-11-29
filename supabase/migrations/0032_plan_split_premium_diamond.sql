-- Digital SchoolVerse - migration 0032: Premium / Diamond plan split
-- Run in the Supabase SQL editor AFTER 0031_class_registration_links.sql.
-- This migration does NOT edit any earlier migration.
--
-- What it does:
--   1. Plan values change from Basics / Advanced to Basic / Premium /
--      Diamond. Existing schools map Basics to Basic and Advanced to
--      Diamond (owner's call, 29 Nov 2026). The old check constraint
--      (plan in ('Basics', 'Advanced'), added in migration 0002) is
--      dropped first - any check constraint mentioning plan is
--      dropped, so the rename works whatever its name is - then the
--      rows are mapped, then a new check (plan in ('Basic',
--      'Premium', 'Diamond')) is added and the default becomes
--      'Basic'.
--   2. Per-feature switches on schools, so an admin can switch on a
--      single premium feature without taking a whole tier (user, 27
--      Nov 2026):
--        - feature_games - student games on their own
--        - feature_ai    - the full AI assistant on its own
--      Both default false. No RLS change: the "schools update owner
--      or own admin" policy (migration 0002) already lets the school
--      admin update their own school row and the owner update any.
--   3. No prices are stored - tiers show without prices until the
--      owner supplies them.

-- ---------------------------------------------------------------- 1. plan rename
-- Drop any check constraint that mentions plan, whatever it is called.
do $$
declare r record;
begin
  for r in
    select conname from pg_constraint
    where conrelid = 'public.schools'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%plan%'
  loop
    execute 'alter table public.schools drop constraint ' || quote_ident(r.conname);
  end loop;
end $$;

-- Map the old values to the new ones.
update public.schools set plan = 'Basic' where plan = 'Basics';
update public.schools set plan = 'Diamond' where plan = 'Advanced';

-- New allowed values, and the default for new schools.
alter table public.schools
  add constraint schools_plan_check
  check (plan in ('Basic', 'Premium', 'Diamond'));
alter table public.schools alter column plan set default 'Basic';

-- ---------------------------------------------------------------- 2. per-feature switches
alter table public.schools
  add column if not exists feature_games boolean not null default false,
  add column if not exists feature_ai boolean not null default false;
