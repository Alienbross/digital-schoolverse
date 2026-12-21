-- Digital SchoolVerse - migration 0053: phone push notifications
-- Run in the Supabase SQL editor AFTER 0052_game_scores_rls_fix.sql.
-- This migration does NOT edit 0001-0052.
--
-- Web Push subscriptions: one row per browser/device a signed-in
-- user turned phone notifications on from. The endpoint + keys are
-- what the server needs to deliver a push; they belong to that
-- user's device only, so RLS lets a user see and manage only their
-- own rows. Nobody can read another person's subscriptions from the
-- client.
--
-- Sending goes through two SECURITY DEFINER helpers, in the same
-- style as notify_recipients (0027):
--   - push_targets: given a school, recipient profile ids and the
--     exact title of a notification written in the last 15 minutes,
--     returns those recipients' subscriptions plus that
--     notification's body/link. The caller must be in the school
--     (or the platform owner) and a matching recent notification
--     must exist, so the send route can never be used as an open
--     relay to push arbitrary text to arbitrary people.
--   - prune_push_subscription: deletes one subscription by id when
--     the push service reports it gone (404/410). Caller must be in
--     the subscription's school (or the owner, or the owner of the
--     subscription).
--
-- No passwords, tokens or keys are added anywhere. The VAPID keys
-- live in Vercel env vars only (NEXT_PUBLIC_VAPID_PUBLIC_KEY and
-- VAPID_PRIVATE_KEY), never in the database.

-- ---------------------------------------------------------------- table
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  school_id uuid references public.schools(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_profile_idx
  on public.push_subscriptions(profile_id);
create index if not exists push_subscriptions_school_idx
  on public.push_subscriptions(school_id);

alter table public.push_subscriptions enable row level security;

-- Own rows only: a user manages the devices they turned on.
-- (auth.uid() is the profile id - profiles.id references auth.users.)
drop policy if exists "push_subscriptions own" on public.push_subscriptions;
create policy "push_subscriptions own" on public.push_subscriptions
  for all to authenticated
  using (profile_id = auth.uid())
  with check (
    profile_id = auth.uid()
    and (school_id is null or school_id = public.my_school_id())
  );

-- ---------------------------------------------------------------- send helpers
create or replace function public.push_targets(
  p_school_id uuid,
  p_recipient_ids uuid[],
  p_title text
)
returns table (
  subscription_id uuid,
  endpoint text,
  p256dh text,
  auth text,
  body text,
  link text,
  slug text
)
language plpgsql security definer set search_path = public as $$
begin
  -- Caller must be in this school (or the platform owner).
  if not (
    public.is_platform_owner()
    or public.my_school_id() = p_school_id
  ) then
    raise exception 'not in this school';
  end if;
  if p_recipient_ids is null or array_length(p_recipient_ids, 1) is null then
    return;
  end if;
  -- Only subscriptions of recipients who really got this exact
  -- notification in the last 15 minutes. The body/link come from
  -- the stored notification, never from the caller.
  return query
  select s.id, s.endpoint, s.p256dh, s.auth, n.body, n.link, sc.slug
  from public.push_subscriptions s
  join public.schools sc on sc.id = p_school_id
  join public.notifications n
    on n.recipient_id = s.profile_id
   and n.school_id = p_school_id
   and n.title = p_title
   and n.created_at > now() - interval '15 minutes'
  where s.profile_id = any (p_recipient_ids);
end;
$$;

grant execute on function public.push_targets(uuid, uuid[], text) to authenticated;

create or replace function public.prune_push_subscription(p_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from public.push_subscriptions s
  where s.id = p_id
    and (
      public.is_platform_owner()
      or s.profile_id = auth.uid()
      or s.school_id = public.my_school_id()
    );
end;
$$;

grant execute on function public.prune_push_subscription(uuid) to authenticated;
