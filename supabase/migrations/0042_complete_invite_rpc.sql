-- Digital SchoolVerse - migration 0042: complete an invite via RPC
--
--   Live bug (2026-12-03, found by end-to-end verification): a new
--   school admin signed in at /<slug>/login with the password set at
--   school creation. Authentication worked, but finishing the invite
--   failed with "Could not create your profile: new row violates
--   row-level security policy for table profiles" - the client-side
--   insert into profiles had to pass the "profiles insert own via
--   invite" policy, and it did not pass on first sign-in. The page
--   stayed on the login form. A later attempt did create the profile
--   and mark the invite Accepted, so the invite link then said
--   "This invite is accepted. Ask for a new one." - a dead end for a
--   real admin, who would not know to reload the login page.
--
--   What it does:
--   1. `public.complete_invite(p_token)` - SECURITY DEFINER. For the
--      signed-in user only: checks the invite belongs to their email,
--      creates their profile row from the invite, and marks the
--      invite Accepted - all in one transaction, so a failed profile
--      insert can never leave an accepted invite behind.
--   2. `public.complete_invite_for_email(p_email, p_school_id)` -
--      SECURITY DEFINER. Same completion, found by email (and one
--      school) instead of by token - the sign-in path for logins
--      created at school creation, where no invite token was ever
--      saved in the browser.
--   3. Recovery: an invite already Accepted by the caller, where the
--      caller still has no profile (the half-finished state the bug
--      left behind), finishes the profile instead of erroring. The
--      invite link and the sign-in page both recover from it.
--
--   The client-side profile insert in src/lib/invites.ts is replaced
--   by these RPCs. No RLS policy is changed. No password is involved.

-- ------------------------------------------------ complete_invite
create or replace function public.complete_invite(p_token text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user_id uuid := auth.uid();
  v_email text;
  v_inv public.invites%rowtype;
  v_has_profile boolean;
begin
  if v_user_id is null then
    return jsonb_build_object('ok', false, 'error', 'You are not signed in yet.');
  end if;
  select lower(email) into v_email from auth.users where id = v_user_id;
  if v_email is null then
    return jsonb_build_object('ok', false, 'error', 'You are not signed in yet.');
  end if;

  select * into v_inv from public.invites where token = p_token;
  if v_inv.id is null then
    return jsonb_build_object('ok', false, 'error', 'Invite not found.');
  end if;
  if lower(v_inv.email) <> v_email then
    return jsonb_build_object(
      'ok', false,
      'error', 'This invite was sent to ' || v_inv.email || '. Sign in with that email.'
    );
  end if;

  if v_inv.status = 'Accepted' then
    -- Recovery: already accepted, but by someone else - not ours.
    if v_inv.accepted_by is not null and v_inv.accepted_by <> v_user_id then
      return jsonb_build_object('ok', false, 'error', 'This invite is accepted.');
    end if;
    -- Already accepted by us and the profile exists: nothing to do.
    select exists(select 1 from public.profiles where id = v_user_id)
      into v_has_profile;
    if v_has_profile then
      return jsonb_build_object(
        'ok', true, 'error', null,
        'school_id', v_inv.school_id, 'role', v_inv.role, 'already', true
      );
    end if;
    -- Accepted but no profile: fall through and finish the profile
    -- below, without re-marking the invite.
  elsif v_inv.status <> 'Pending' then
    return jsonb_build_object(
      'ok', false,
      'error', 'This invite is ' || lower(v_inv.status) || '.'
    );
  elsif v_inv.expires_at < now() then
    return jsonb_build_object('ok', false, 'error', 'This invite has expired.');
  end if;

  -- Invites can never carry the platform_owner role (table check),
  -- but stay defensive: nobody promotes themselves through an invite.
  if v_inv.role = 'platform_owner' then
    return jsonb_build_object('ok', false, 'error', 'This invite is not valid.');
  end if;

  -- Create the profile if missing. One statement, same transaction
  -- as the accept below, so a failure here rolls everything back
  -- and the invite stays Pending.
  insert into public.profiles
    (id, email, display_name, role, school_id, teacher_id, student_id, parent_id)
  values
    (v_user_id, v_email, nullif(split_part(v_email, '@', 1), ''),
     v_inv.role, v_inv.school_id, v_inv.teacher_id, v_inv.student_id, v_inv.parent_id)
  on conflict (id) do nothing;

  -- Mark accepted only now that the profile exists.
  if v_inv.status = 'Pending' then
    update public.invites
      set status = 'Accepted', accepted_at = now(), accepted_by = v_user_id
      where id = v_inv.id;
  end if;

  return jsonb_build_object(
    'ok', true, 'error', null,
    'school_id', v_inv.school_id, 'role', v_inv.role
  );
end;
$$;

grant execute on function public.complete_invite(text) to authenticated;

-- ------------------------------------------------ complete_invite_for_email
create or replace function public.complete_invite_for_email(p_email text, p_school_id uuid default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user_id uuid := auth.uid();
  v_email text;
  v_token text;
begin
  if v_user_id is null then
    return jsonb_build_object('ok', false, 'error', 'You are not signed in yet.');
  end if;
  select lower(email) into v_email from auth.users where id = v_user_id;
  if v_email is null then
    return jsonb_build_object('ok', false, 'error', 'You are not signed in yet.');
  end if;
  -- Only ever complete an invite sent to the caller's own email.
  if lower(p_email) <> v_email then
    return jsonb_build_object('ok', false, 'error', 'That invite was sent to a different email.');
  end if;

  select token into v_token
  from public.invites
  where lower(email) = v_email
    and (p_school_id is null or school_id = p_school_id)
    and (
      (status = 'Pending' and expires_at > now())
      or status = 'Accepted'
    )
  order by created_at desc
  limit 1;

  if v_token is null then
    return jsonb_build_object('ok', true, 'error', null, 'nothing', true);
  end if;
  return public.complete_invite(v_token);
end;
$$;

grant execute on function public.complete_invite_for_email(text, uuid) to authenticated;
