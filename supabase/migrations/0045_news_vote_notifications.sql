-- Digital SchoolVerse - migration 0045: news + vote notifications that reach people
--
--   Live bug (2026-12-04, user report): the admin posted a news item
--   and created a vote, and neither appeared anywhere - not on the
--   notification board of the concerned users, and parents had no
--   news module to check. Three separate defects fed it:
--
--   1. Votes never notified anyone. createVote (src/lib/voting.ts)
--      inserted the vote and its options and returned - no
--      notification fan-out at all. A vote only existed on the
--      Voting page, which users had to open by themselves.
--   2. Parents' news notifications were swallowed by the weekly
--      digest. createNews (src/lib/news.ts) routed parent recipients
--      through notifyParentsDigestAware (migration 0039), and the
--      digest is on by default - so the news was queued in
--      parent_digest_items and no notification row was created until
--      the admin sent the weekly summary. School news is meant to be
--      seen when it is posted, so news now notifies parents straight
--      away like everyone else. Homework still uses the digest.
--   3. Class-scoped votes were invisible to parents.
--      fetchClassIdsForUser (src/lib/voting.ts) filtered
--      parent_children by status = 'Active', but that table only
--      ever holds Pending / Approved / Rejected (migration 0006) -
--      so it always returned no classes and a parents_of_class vote
--      never matched any parent. Fixed in the client (0045 does not
--      touch it); the resolver below uses 'Approved'.
--
--   What it does:
--   1. `public.audience_profile_ids(p_school_id, p_audience,
--      p_class_ids)` - SECURITY DEFINER. Resolves the Active profile
--      ids of one audience server-side, so neither news nor votes
--      depends on a client-side profiles read: everybody,
--      parents_of_classes / parents_of_class (Approved link to a
--      pupil in one of the classes), students_of_class, teachers_only
--      (teachers + school admin), teachers_primary / teachers_secondary
--      (teachers of a class of that stage). Only the platform owner
--      or a caller in that school may use it.
--   2. `public.news_reads` - one row per user per news item they
--      have read, so the news page can show how many items a user
--      still needs to read. RLS: a user reads and writes only their
--      own rows, and only for news in their own school.
--
--   No RLS policy is changed. No password is involved.

-- ------------------------------------------------ audience_profile_ids
create or replace function public.audience_profile_ids(
  p_school_id uuid,
  p_audience text,
  p_class_ids uuid[]
)
returns uuid[]
language plpgsql stable security definer set search_path = public as $$
declare
  v_ids uuid[];
begin
  -- Caller must be the platform owner or in this school.
  if not (
    public.is_platform_owner()
    or public.my_school_id() = p_school_id
  ) then
    raise exception 'not in this school';
  end if;

  if p_audience = 'everybody' then
    select array_agg(id) into v_ids
    from public.profiles
    where school_id = p_school_id and status = 'Active';
  elsif p_audience in ('parents_of_classes', 'parents_of_class') then
    select array_agg(p.id) into v_ids
    from public.profiles p
    where p.school_id = p_school_id
      and p.status = 'Active'
      and p.role = 'parent'
      and exists (
        select 1 from public.parent_children pc
        join public.students s on s.id = pc.student_id
        where pc.parent_id = p.parent_id
          and pc.status = 'Approved'
          and s.class_id = any (p_class_ids)
      );
  elsif p_audience = 'students_of_class' then
    select array_agg(p.id) into v_ids
    from public.profiles p
    join public.students s on s.id = p.student_id
    where p.school_id = p_school_id
      and p.status = 'Active'
      and p.role = 'student'
      and s.class_id = any (p_class_ids);
  elsif p_audience = 'teachers_only' then
    select array_agg(id) into v_ids
    from public.profiles
    where school_id = p_school_id
      and status = 'Active'
      and role in ('teacher', 'school_admin');
  elsif p_audience in ('teachers_primary', 'teachers_secondary') then
    select array_agg(p.id) into v_ids
    from public.profiles p
    where p.school_id = p_school_id
      and p.status = 'Active'
      and p.role = 'teacher'
      and exists (
        select 1 from public.classes c
        where c.school_id = p_school_id
          and c.stage = case when p_audience = 'teachers_primary' then 'Primary' else 'Secondary' end
          and (
            c.class_teacher_id = p.teacher_id
            or exists (select 1 from public.class_subjects cs
                       where cs.class_id = c.id and cs.teacher_id = p.teacher_id)
            or exists (select 1 from public.teacher_class_picks tp
                       where tp.class_id = c.id and tp.teacher_id = p.teacher_id)
          )
      );
  else
    v_ids := '{}'::uuid[];
  end if;

  return coalesce(v_ids, '{}'::uuid[]);
end;
$$;

grant execute on function public.audience_profile_ids(uuid, text, uuid[]) to authenticated;

-- ---------------------------------------------------------------- news_reads
create table if not exists public.news_reads (
  id uuid primary key default gen_random_uuid(),
  news_id uuid not null references public.school_news(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  read_at timestamptz not null default now(),
  unique (news_id, profile_id)
);
create index if not exists news_reads_profile_idx
  on public.news_reads(profile_id, read_at desc);

alter table public.news_reads enable row level security;

-- Read and write only your own rows, and only for news in your own
-- school (the platform owner reads news in admin mode and never
-- needs a read row).
create policy "news reads read own" on public.news_reads
  for select to authenticated
  using (profile_id = auth.uid());
create policy "news reads insert own" on public.news_reads
  for insert to authenticated
  with check (
    profile_id = auth.uid()
    and exists (
      select 1 from public.school_news n
      where n.id = news_reads.news_id
        and n.school_id = public.my_school_id()
    )
  );
