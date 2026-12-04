-- Digital SchoolVerse - migration 0044: Mother Board logins count via RPC
--
--   Live bug (2026-12-04, verified on the Mother Board): the
--   Analytics page always showed 0 Schools, 0 Logins, 0 Pupils, 0 Fees
--   and "No schools yet", even though 3 schools exist and the Home and
--   Schools pages show them. Two separate defects fed it:
--
--   1. The page loaded everything in one long sequential loop and
--      only set any state after the loop AND a final profiles count
--      had finished - so while it was loading, and if anything in the
--      loop stalled, the page sat at zeros with a misleading
--      "No schools yet". Home and Schools set their lists first and
--      load counts after, which is why they showed data. Fixed in the
--      page itself (progressive load, parallel per-school rows), not
--      here.
--   2. The Logins total came from a direct client-side count on
--      public.profiles, and that read returns nothing for the owner
--      even though profile rows exist: Home showed 0 Logins and the
--      Logins page showed "0 login(s)" on the same live check, and
--      src/lib/auth.tsx already documents that the direct profiles
--      read "can return nothing even when the row exists" - which is
--      why the my_profile() RPC (migration 0013) exists. A direct
--      count can therefore never give the real Logins total.
--
--   What it does:
--   1. `public.mother_board_logins_count()` - SECURITY DEFINER.
--      Returns the number of profile rows, for the platform owner
--      only. Anyone else gets 0. The Analytics page uses it for its
--      Logins total, and falls back to the direct count if this
--      function has not been run live yet.
--
--   No RLS policy is changed. No password is involved.

-- ------------------------------------------------ mother_board_logins_count
create or replace function public.mother_board_logins_count()
returns integer
language sql stable security definer set search_path = public as $$
  select case
    when public.is_platform_owner() then (select count(*)::integer from public.profiles)
    else 0
  end;
$$;

grant execute on function public.mother_board_logins_count() to authenticated;
