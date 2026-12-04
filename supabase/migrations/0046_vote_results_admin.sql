-- Digital SchoolVerse - migration 0046: admin vote results via RPC
--
--   The school admin had no way to see how a vote was going: the
--   Voting page only showed results (counts only) after a vote
--   closed, with no View button, no timing, and no list of who
--   voted. The admin needs live metrics while voting is still open:
--   when the vote was created, when it opens / closes, votes per
--   option, total voters, and - only when the vote is NOT anonymous -
--   who voted for what.
--
--   What it does:
--   1. `public.vote_results_admin(p_vote_id)` - SECURITY DEFINER.
--      Returns the vote, per-option counts, total ballots, and the
--      voter list. Voter names resolve server-side from profiles
--      (display_name, else the linked teacher / student / parent
--      name, else email) so the page never depends on a client-side
--      profiles read. When the vote is anonymous the voters array
--      is always empty - counts only, never names. Only the platform
--      owner or that school's school_admin may call it; anyone else
--      gets an error object. It works while the vote is still open
--      as well as after it closes - voters themselves still only
--      see results after a vote closes (src/lib/voting.ts,
--      fetchVoteResults, unchanged).
--
--   No RLS policy is changed. No password is involved.

-- ------------------------------------------------ vote_results_admin
create or replace function public.vote_results_admin(p_vote_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when v.id is null then
      jsonb_build_object('error', 'This vote no longer exists.')
    when not (
      public.is_platform_owner()
      or (v.school_id = public.my_school_id() and public.my_role() = 'school_admin')
    ) then
      jsonb_build_object('error', 'Only the school admin can see vote results.')
    else jsonb_build_object(
      'vote', jsonb_build_object(
        'id', v.id,
        'school_id', v.school_id,
        'title', v.title,
        'question', v.question,
        'anonymous', v.anonymous,
        'audience_type', v.audience_type,
        'class_id', v.class_id,
        'opens_at', v.opens_at,
        'closes_at', v.closes_at,
        'status', v.status,
        'created_by', v.created_by,
        'created_at', v.created_at
      ),
      'options', (
        select coalesce(jsonb_agg(
          jsonb_build_object(
            'id', o.id,
            'name', o.name,
            'image_url', o.image_url,
            'sort_order', o.sort_order,
            'count', (select count(*) from public.vote_ballots b where b.option_id = o.id)
          ) order by o.sort_order
        ), '[]'::jsonb)
        from public.vote_options o
        where o.vote_id = v.id
      ),
      'total', (
        select count(*) from public.vote_ballots b where b.vote_id = v.id
      ),
      'voters', case when v.anonymous then '[]'::jsonb else (
        select coalesce(jsonb_agg(
          jsonb_build_object(
            'name', coalesce(
              p.display_name,
              (select t.first_name || ' ' || t.last_name
                 from public.teachers t where t.id = p.teacher_id),
              (select s.first_name || ' ' || s.last_name
                 from public.students s where s.id = p.student_id),
              (select pa.first_name || ' ' || pa.last_name
                 from public.parents pa where pa.id = p.parent_id),
              p.email
            ),
            'role', p.role,
            'option_id', b.option_id,
            'option_name', o.name,
            'voted_at', b.voted_at
          ) order by b.voted_at
        ), '[]'::jsonb)
        from public.vote_ballots b
        join public.profiles p on p.id = b.voter_id
        left join public.vote_options o on o.id = b.option_id
        where b.vote_id = v.id
      ) end
    )
  end
  from public.votes v
  where v.id = p_vote_id;
$$;

grant execute on function public.vote_results_admin(uuid) to authenticated;
