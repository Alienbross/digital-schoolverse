-- Digital SchoolVerse - migration 0051: parent identity resolution
--
--   Live bug (2026-12-07): parent Ngozi Obi signs in and her
--   workspace says "No children linked to this account yet", and her
--   Games page shows no per-child controls - yet parent_children
--   links her to Emeka Obi (Mother, Approved) under the parent
--   record 1c37680c-8219-4095-b5b9-eb738572e46b. Cause: every parent
--   lookup in the app and the database trusts one pointer,
--   profiles.parent_id, with no fallback. Ngozi's login points at a
--   different parents row than the one holding her Approved link
--   (a duplicate row: register_self always inserted a new parents
--   row instead of reusing the one already on file for that email),
--   so the workspace query, the games controls, the bios, the
--   is_my_child RLS helper, the sickbay alert lookup, the
--   news/vote audience resolver and the absence-email / homework
--   reminder recipient maps all silently found nothing.
--
--   What it does:
--   1. parent_ids_for_profile() - all parent record ids belonging
--      to a login: the profile's stored pointer, plus any parents
--      row in the same school whose email matches the login email.
--      profile_id_for_parent() - the reverse: the Active parent
--      login for a parent record, by pointer or by matching email.
--   2. my_parent_id() reworked: the single parent record that
--      actually holds this login's links (Approved links first),
--      instead of the raw stored pointer. is_my_child() now checks
--      the union of the login's parent records. my_parent_ids()
--      and my_approved_child_ids() expose both to callers.
--   3. parent_profiles_for_parent_ids() - login ids for a set of
--      parent records, by pointer or email (absence emails and
--      evening homework reminders used a client-side profiles read
--      keyed on the pointer and missed the same parents).
--   4. The server-side resolvers use the same fallback:
--      parent_profile_ids_for_student (0029, sickbay + bus),
--      audience_profile_ids (0045, news + votes to parents of a
--      class), decide_pupil_link (link decided notice).
--   5. decide_registration now approves links under every parent
--      record belonging to the login, not just the pointed-at one.
--   6. The duplicate can no longer be created: register_self (the
--      live 0011 overload) reuses the parents row already on file
--      for the email in the school, and complete_invite falls back
--      to that row when the invite carries no parent record.
--   7. Client (src/lib/auth.tsx): a parent's loaded profile now
--      carries the resolved parent id, so the workspace, games,
--      extra lessons, bus, voting and news all read the right row.
--      The parent workspace children list now shows Approved links
--      only (Pending / Rejected stay visible under "My pupils").
--
--   Nothing about the approval flow changes: links still start
--   Pending, still need admin / class-teacher approval, and
--   Rejected links are never shown as children or notified. No
--   consent is invented: a parent_game_settings row is still only
--   created when the parent picks a games mode themselves.
--
--   Live data note: if a parents row has no email on file, the
--   email fallback cannot match it - check live with
--   select id, email from parents where id = '1c37680c-8219-4095-b5b9-eb738572e46b'
--   and, if the email is blank, repair the pointer directly with
--   update profiles set parent_id = '1c37680c-8219-4095-b5b9-eb738572e46b'
--   where email = 'ngozi.obi@greenfield.test'.
--   The code fix makes the workspace work even before that repair.

-- ---------------------------------------------------------------- helpers: parent records of a login
create or replace function public.parent_ids_for_profile(p_profile_id uuid)
returns table (parent_id uuid)
language sql stable security definer set search_path = public as $$
  select p.parent_id
  from public.profiles p
  where p.id = p_profile_id
    and p.parent_id is not null
    and exists (select 1 from public.parents par where par.id = p.parent_id)
  union
  select par.id
  from public.parents par
  join public.profiles p on p.id = p_profile_id
  where par.school_id = p.school_id
    and par.email is not null
    and lower(par.email) = lower(p.email);
$$;

grant execute on function public.parent_ids_for_profile(uuid) to authenticated;

-- ---------------------------------------------------------------- helper: login of a parent record
create or replace function public.profile_id_for_parent(p_parent_id uuid)
returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(
    -- The login whose profile points at this parent record.
    (select p.id from public.profiles p
     where p.parent_id = p_parent_id and p.role = 'parent' and p.status = 'Active'
     order by p.created_at limit 1),
    -- Otherwise the Active parent login whose email matches the
    -- parent record's email in the same school: the pointer is
    -- wrong or was never set, but the person is the same.
    (select p.id from public.profiles p
     join public.parents par on par.id = p_parent_id
     where p.role = 'parent' and p.status = 'Active'
       and p.school_id = par.school_id
       and par.email is not null
       and lower(p.email) = lower(par.email)
     order by p.created_at limit 1)
  );
$$;

grant execute on function public.profile_id_for_parent(uuid) to authenticated;

-- ---------------------------------------------------------------- my parent records (caller)
create or replace function public.my_parent_ids()
returns table (parent_id uuid)
language sql stable security definer set search_path = public as $$
  select parent_id from public.parent_ids_for_profile(auth.uid());
$$;

grant execute on function public.my_parent_ids() to authenticated;

-- ---------------------------------------------------------------- my parent record (caller, best single)
-- Reworked (was migration 0005): the raw stored pointer is only
-- trusted when it actually holds this login's links. Otherwise the
-- parent record sharing the login email that holds Approved links
-- wins, so a wrong or duplicate pointer stops orphaning the parent.
create or replace function public.my_parent_id()
returns uuid
language sql stable security definer set search_path = public as $$
  with mine as (
    select parent_id from public.my_parent_ids()
  ),
  ranked as (
    select
      m.parent_id,
      exists (select 1 from public.parent_children pc
              where pc.parent_id = m.parent_id and pc.status = 'Approved') as has_approved,
      exists (select 1 from public.parent_children pc
              where pc.parent_id = m.parent_id) as has_any,
      (m.parent_id = (select p.parent_id from public.profiles p where p.id = auth.uid())) as is_pointer
    from mine m
  )
  select parent_id from ranked
  order by has_approved desc, has_any desc, is_pointer desc
  limit 1;
$$;

-- ---------------------------------------------------------------- is_my_child: any of my parent records
-- Reworked (was migration 0005): a pupil linked under any parent
-- record belonging to me counts, not only under the stored pointer.
create or replace function public.is_my_child(p_student_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.parent_children pc
    where pc.parent_id in (select parent_id from public.my_parent_ids())
      and pc.student_id = p_student_id
  );
$$;

-- ---------------------------------------------------------------- my approved children (caller)
create or replace function public.my_approved_child_ids()
returns table (student_id uuid)
language sql stable security definer set search_path = public as $$
  select pc.student_id from public.parent_children pc
  where pc.parent_id in (select parent_id from public.my_parent_ids())
    and pc.status = 'Approved';
$$;

grant execute on function public.my_approved_child_ids() to authenticated;

-- ---------------------------------------------------------------- logins for a set of parent records
create or replace function public.parent_profiles_for_parent_ids(p_parent_ids uuid[])
returns table (parent_id uuid, profile_id uuid)
language sql stable security definer set search_path = public as $$
  select par.id, public.profile_id_for_parent(par.id)
  from public.parents par
  where par.id = any (p_parent_ids)
    and (public.is_platform_owner() or par.school_id = public.my_school_id())
    and public.profile_id_for_parent(par.id) is not null;
$$;

grant execute on function public.parent_profiles_for_parent_ids(uuid[]) to authenticated;

-- ---------------------------------------------------------------- register_self: reuse the parent row (0011, live path)
create or replace function public.register_self(
  p_school_id uuid,
  p_role text,
  p_first_name text,
  p_last_name text,
  p_phone text,
  p_class_id uuid,
  p_pupils jsonb,
  p_student_id uuid default null,
  p_class_picks jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(auth.jwt() ->> 'email');
  v_school record;
  v_teacher_id uuid;
  v_student_id uuid;
  v_parent_id uuid;
  v_admission text;
  v_seq integer;
  v_pupil jsonb;
  v_pupil_id uuid;
  v_pupil_class uuid;
  v_pupil_first text;
  v_pupil_last text;
  v_pupil_class_name text;
  v_matches integer;
  v_name text;
  v_status text := 'Pending';
  v_pre_verified boolean := false;
  v_pick jsonb;
  v_pick_class uuid;
  v_pick_subject uuid;
  v_matched record;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'You are not signed in yet.');
  end if;
  if v_email is null or v_email = '' then
    return jsonb_build_object('ok', false, 'error', 'Your login has no email address.');
  end if;
  if exists (select 1 from public.profiles where id = v_uid) then
    return jsonb_build_object('ok', false, 'error', 'This login already has a profile. Sign in instead.');
  end if;
  select * into v_school from public.schools where id = p_school_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'School not found.');
  end if;
  if p_role not in ('teacher', 'student', 'parent') then
    return jsonb_build_object('ok', false, 'error', 'School admins do not self-register — the platform owner invites them from the Mother Board.');
  end if;
  if p_role = 'teacher' and not coalesce(v_school.reg_teacher_open, false) then
    return jsonb_build_object('ok', false, 'error', 'Teacher registration is not open yet. Ask the school admin when it opens.');
  end if;
  if p_role = 'student' and not coalesce(v_school.reg_student_open, false) then
    return jsonb_build_object('ok', false, 'error', 'Student registration is not open yet. Ask the school admin when it opens.');
  end if;
  if p_role = 'parent' and not coalesce(v_school.reg_parent_open, false) then
    return jsonb_build_object('ok', false, 'error', 'Parent registration is not open yet. Ask the school admin when it opens.');
  end if;
  if trim(coalesce(p_first_name, '')) = '' or trim(coalesce(p_last_name, '')) = '' then
    return jsonb_build_object('ok', false, 'error', 'Enter your first and last name.');
  end if;

  if p_role = 'teacher' then
    insert into public.teachers (school_id, first_name, last_name, email, phone, role)
    values (p_school_id, trim(p_first_name), trim(p_last_name), v_email,
            nullif(trim(coalesce(p_phone, '')), ''), 'Teacher')
    returning id into v_teacher_id;
    -- The classes (and subjects) this teacher picked themself.
    if p_class_picks is not null then
      for v_pick in select * from jsonb_array_elements(p_class_picks) loop
        v_pick_class := (v_pick ->> 'class_id')::uuid;
        v_pick_subject := null;
        if (v_pick ->> 'subject_id') is not null then
          v_pick_subject := (v_pick ->> 'subject_id')::uuid;
        end if;
        if not exists (select 1 from public.classes where id = v_pick_class and school_id = p_school_id) then
          continue;
        end if;
        if v_pick_subject is not null and not exists (
          select 1 from public.subjects where id = v_pick_subject and school_id = p_school_id
        ) then
          continue;
        end if;
        insert into public.teacher_class_picks (school_id, teacher_id, class_id, subject_id)
        values (p_school_id, v_teacher_id, v_pick_class, v_pick_subject)
        on conflict do nothing;
      end loop;
    end if;
  elsif p_role = 'student' then
    if p_student_id is not null then
      -- Pre-verified: claim a pupil the admin already uploaded.
      select s.id, s.admission_no, s.class_id
        into v_matched
      from public.students s
      where s.id = p_student_id and s.school_id = p_school_id;
      if not found then
        return jsonb_build_object('ok', false, 'error', 'That pupil could not be found in this school. Check the student ID, or register as a new pupil.');
      end if;
      if exists (select 1 from public.profiles where student_id = p_student_id) then
        return jsonb_build_object('ok', false, 'error', 'This pupil already has a login. If that is you, sign in instead - or ask the school for help.');
      end if;
      v_student_id := p_student_id;
      v_admission := v_matched.admission_no;
      v_pre_verified := true;
      v_status := 'Active';
    else
      -- Manual path (unchanged): a new pupil row, Pending approval.
      if p_class_id is null
        or not exists (select 1 from public.classes where id = p_class_id and school_id = p_school_id) then
        return jsonb_build_object('ok', false, 'error', 'Choose your class.');
      end if;
      select count(*) + 1 into v_seq from public.students where school_id = p_school_id;
      v_admission := 'DSV/' || extract(year from now())::text || '/' || lpad(v_seq::text, 4, '0');
      insert into public.students (school_id, class_id, admission_no, first_name, last_name)
      values (p_school_id, p_class_id, v_admission, trim(p_first_name), trim(p_last_name))
      returning id into v_student_id;
    end if;
  else
    -- Reuse the parents row already on file for this email in this
    -- school instead of always inserting a new one. A second row
    -- orphans the links under the first: the profile points at the
    -- newest row only, so the parent's Approved children under the
    -- older row never resolve (live bug 2026-12-07: Ngozi Obi's
    -- Approved link to Emeka sat under the older row while her
    -- login pointed at a newer duplicate).
    select id into v_parent_id
    from public.parents
    where school_id = p_school_id and lower(email) = v_email
    order by created_at limit 1;
    if v_parent_id is null then
      insert into public.parents (school_id, first_name, last_name, phone, email)
      values (p_school_id, trim(p_first_name), trim(p_last_name),
              nullif(trim(coalesce(p_phone, '')), ''), v_email)
      returning id into v_parent_id;
    end if;

    if p_pupils is not null then
      for v_pupil in select * from jsonb_array_elements(p_pupils) loop
        v_pupil_id := null;
        v_pupil_class := null;
        if v_pupil ? 'student_id' and (v_pupil ->> 'student_id') is not null then
          select s.id, s.class_id, s.first_name, s.last_name
            into v_pupil_id, v_pupil_class, v_pupil_first, v_pupil_last
          from public.students s
          where s.id = (v_pupil ->> 'student_id')::uuid and s.school_id = p_school_id;
          if v_pupil_id is null then
            return jsonb_build_object('ok', false, 'error', 'One of the pupils could not be found in this school. Check the admission number.');
          end if;
        elsif v_pupil ? 'first_name' and v_pupil ? 'last_name' then
          select count(*) into v_matches
          from public.students s
          where s.school_id = p_school_id
            and lower(s.first_name) = lower(trim(v_pupil ->> 'first_name'))
            and lower(s.last_name) = lower(trim(v_pupil ->> 'last_name'))
            and ((v_pupil ->> 'class_id') is null or s.class_id = (v_pupil ->> 'class_id')::uuid);
          if v_matches = 0 then
            return jsonb_build_object('ok', false, 'error',
              'No pupil matches "' || trim(v_pupil ->> 'first_name') || ' ' || trim(v_pupil ->> 'last_name') || '". Check the spelling and class, or use the admission number.');
          end if;
          if v_matches > 1 then
            return jsonb_build_object('ok', false, 'error',
              'More than one pupil is called "' || trim(v_pupil ->> 'first_name') || ' ' || trim(v_pupil ->> 'last_name') || '". Use the admission number to pick the right one.');
          end if;
          select s.id, s.class_id, s.first_name, s.last_name
            into v_pupil_id, v_pupil_class, v_pupil_first, v_pupil_last
          from public.students s
          where s.school_id = p_school_id
            and lower(s.first_name) = lower(trim(v_pupil ->> 'first_name'))
            and lower(s.last_name) = lower(trim(v_pupil ->> 'last_name'))
            and ((v_pupil ->> 'class_id') is null or s.class_id = (v_pupil ->> 'class_id')::uuid)
          limit 1;
        else
          continue;
        end if;

        insert into public.parent_children (parent_id, student_id, relationship, status)
        values (v_parent_id, v_pupil_id, nullif(trim(coalesce(v_pupil ->> 'relationship', '')), ''), 'Pending')
        on conflict (parent_id, student_id) do nothing;

        select c.name into v_pupil_class_name
        from public.classes c where c.id = v_pupil_class;
        v_name := trim(p_first_name) || ' ' || trim(p_last_name);
        insert into public.notifications (school_id, recipient_id, kind, title, body, link)
        select p_school_id, pr.id, 'pupil_link',
          'New pupil link to check',
          v_name || ' (parent) linked ' || v_pupil_first || ' ' || v_pupil_last ||
            coalesce(' · ' || v_pupil_class_name, '') ||
            ' as their child. Check it is the right pupil before the link is approved.',
          '/registration'
        from public.profiles pr
        where pr.school_id = p_school_id
          and pr.role = 'teacher'
          and pr.teacher_id is not null
          and (
            exists (select 1 from public.classes c
                    where c.id = v_pupil_class and c.class_teacher_id = pr.teacher_id)
            or exists (select 1 from public.class_subjects cs
                       where cs.class_id = v_pupil_class and cs.teacher_id = pr.teacher_id)
          );
      end loop;
    end if;
  end if;

  insert into public.profiles (id, email, display_name, role, school_id,
    teacher_id, student_id, parent_id, status, approved_at)
  values (v_uid, v_email, trim(p_first_name) || ' ' || trim(p_last_name),
    p_role, p_school_id, v_teacher_id, v_student_id, v_parent_id, v_status,
    case when v_pre_verified then now() else null end);

  -- Notify every school admin - except for a pre-verified student,
  -- who needs no approval and is straight in.
  if not v_pre_verified then
    insert into public.notifications (school_id, recipient_id, kind, title, body, link)
    select p_school_id, pr.id, 'registration',
      'New ' || p_role || ' registration',
      trim(p_first_name) || ' ' || trim(p_last_name) || ' (' || v_email || ') registered as ' ||
        replace(p_role, '_', ' ') || ' and is waiting for approval.',
      '/registration'
    from public.profiles pr
    where pr.school_id = p_school_id and pr.role = 'school_admin';
  end if;

  return jsonb_build_object('ok', true, 'role', p_role,
    'teacher_id', v_teacher_id, 'student_id', v_student_id,
    'parent_id', v_parent_id, 'admission_no', v_admission,
    'status', v_status, 'pre_verified', v_pre_verified);
end;
$$;
grant execute on function public.register_self(uuid, text, text, text, text, uuid, jsonb, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------- decide_registration: approve links under all my parent records (0006)
create or replace function public.decide_registration(
  p_profile_id uuid, p_approve boolean, p_reason text
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_target record;
  v_caller_role text := public.my_role();
  v_caller_school uuid := public.my_school_id();
  v_allowed boolean := false;
  v_pupil_class uuid;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'error', 'You are not signed in.');
  end if;
  -- A still-pending account cannot approve anyone else.
  if not public.is_platform_owner() and public.my_status() <> 'Active' then
    return jsonb_build_object('ok', false, 'error', 'Your account is waiting for approval.');
  end if;
  select * into v_target from public.profiles where id = p_profile_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Account not found.');
  end if;
  if v_target.status <> 'Pending' then
    return jsonb_build_object('ok', false, 'error', 'This account is already ' || lower(v_target.status) || '.');
  end if;

  if public.is_platform_owner() then
    v_allowed := true;
  elsif v_caller_role = 'school_admin' and v_caller_school = v_target.school_id then
    v_allowed := true;
  elsif v_target.role = 'student' and v_caller_role = 'teacher' and v_caller_school = v_target.school_id then
    select class_id into v_pupil_class from public.students where id = v_target.student_id;
    if v_pupil_class is not null and public.i_teach_class(v_pupil_class) then
      v_allowed := true;
    end if;
  elsif v_target.role = 'parent' and v_caller_role = 'teacher'
    and v_caller_school = v_target.school_id
    and public.i_can_approve_parents() then
    v_allowed := true;
  end if;

  if not v_allowed then
    return jsonb_build_object('ok', false, 'error', 'You cannot approve this account.');
  end if;

  if p_approve then
    update public.profiles
      set status = 'Active', approved_by = auth.uid(), approved_at = now(), status_reason = null
      where id = p_profile_id;
    if v_target.role = 'parent' then
      -- Flip links under every parent record that belongs to this
      -- login (pointer row plus any row sharing the login email),
      -- not just the one the profile points at, or a parent whose
      -- pointer is wrong keeps Pending links after approval.
      update public.parent_children set status = 'Approved'
      where parent_id in (select public.parent_ids_for_profile(p_profile_id))
        and status = 'Pending';
    end if;
    insert into public.notifications (school_id, recipient_id, kind, title, body, link)
    values (v_target.school_id, p_profile_id, 'approval',
      'Your account was approved',
      'Your ' || replace(v_target.role, '_', ' ') ||
        ' account was approved. You now have full access to your workspace.',
      '/');
  else
    update public.profiles
      set status = 'Rejected', status_reason = nullif(trim(coalesce(p_reason, '')), ''),
          approved_by = auth.uid(), approved_at = now()
      where id = p_profile_id;
    insert into public.notifications (school_id, recipient_id, kind, title, body, link)
    values (v_target.school_id, p_profile_id, 'rejection',
      'Your registration was not approved',
      'Your ' || replace(v_target.role, '_', ' ') || ' registration was not approved.' ||
        case when nullif(trim(coalesce(p_reason, '')), '') is not null
          then ' Reason: ' || trim(p_reason) else ' Contact the school admin if you think this is a mistake.' end,
      '/');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
grant execute on function public.decide_registration(uuid, boolean, text) to authenticated;

-- ---------------------------------------------------------------- decide_pupil_link: notify the login by pointer or email (0006)
create or replace function public.decide_pupil_link(
  p_link_id uuid, p_approve boolean, p_reason text
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_link record;
  v_pupil record;
  v_parent_profile uuid;
  v_caller_role text := public.my_role();
  v_caller_school uuid := public.my_school_id();
  v_allowed boolean := false;
  v_school_id uuid;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'error', 'You are not signed in.');
  end if;
  -- A still-pending account cannot decide anyone else's link.
  if not public.is_platform_owner() and public.my_status() <> 'Active' then
    return jsonb_build_object('ok', false, 'error', 'Your account is waiting for approval.');
  end if;
  select pc.*, s.school_id, s.class_id, s.first_name, s.last_name
    into v_link
  from public.parent_children pc
  join public.students s on s.id = pc.student_id
  where pc.id = p_link_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Pupil link not found.');
  end if;
  if v_link.status <> 'Pending' then
    return jsonb_build_object('ok', false, 'error', 'This link is already ' || lower(v_link.status) || '.');
  end if;
  v_school_id := v_link.school_id;

  if public.is_platform_owner() then
    v_allowed := true;
  elsif v_caller_role = 'school_admin' and v_caller_school = v_school_id then
    v_allowed := true;
  elsif v_caller_role = 'teacher' and v_caller_school = v_school_id
    and v_link.class_id is not null and public.i_teach_class(v_link.class_id) then
    v_allowed := true;
  end if;
  if not v_allowed then
    return jsonb_build_object('ok', false, 'error', 'You cannot decide this pupil link.');
  end if;

  update public.parent_children
    set status = case when p_approve then 'Approved' else 'Rejected' end
    where id = p_link_id;

  -- Resolve the login by pointer or by the parent record's email,
  -- so the parent is told even when their profile pointer is wrong.
  select public.profile_id_for_parent(v_link.parent_id) into v_parent_profile;
  if v_parent_profile is not null then
    insert into public.notifications (school_id, recipient_id, kind, title, body, link)
    values (v_school_id, v_parent_profile,
      case when p_approve then 'approval' else 'rejection' end,
      case when p_approve then 'Pupil link approved' else 'Pupil link not approved' end,
      case when p_approve
        then 'Your link to ' || v_link.first_name || ' ' || v_link.last_name || ' was approved.'
        else 'Your link to ' || v_link.first_name || ' ' || v_link.last_name ||
          ' was not approved.' ||
          case when nullif(trim(coalesce(p_reason, '')), '') is not null
            then ' Reason: ' || trim(p_reason) else ' Contact the school admin if you think this is a mistake.' end
      end,
      '/parent');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
grant execute on function public.decide_pupil_link(uuid, boolean, text) to authenticated;

-- ---------------------------------------------------------------- complete_invite: fall back to the email-matched parent row (0042)
create or replace function public.complete_invite(p_token text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user_id uuid := auth.uid();
  v_email text;
  v_inv public.invites%rowtype;
  v_has_profile boolean;
  v_parent_id uuid;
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

  -- A parent invite with no parent record attached still belongs
  -- to the parents row already on file for this email: use it so
  -- the new login points at the row that holds the child's link,
  -- instead of leaving parent_id null (live bug 2026-12-07).
  v_parent_id := v_inv.parent_id;
  if v_parent_id is null and v_inv.role = 'parent' then
    select id into v_parent_id from public.parents
    where school_id = v_inv.school_id and lower(email) = v_email
    order by created_at limit 1;
  end if;

  -- Create the profile if missing. One statement, same transaction
  -- as the accept below, so a failure here rolls everything back
  -- and the invite stays Pending.
  insert into public.profiles
    (id, email, display_name, role, school_id, teacher_id, student_id, parent_id)
  values
    (v_user_id, v_email, nullif(split_part(v_email, '@', 1), ''),
     v_inv.role, v_inv.school_id, v_inv.teacher_id, v_inv.student_id, v_parent_id)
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

-- ---------------------------------------------------------------- parent_profile_ids_for_student: pointer or email (0029)
--   this SECURITY DEFINER function, which runs past RLS, and let
--   src/lib/sickbay.ts call it instead of reading `profiles`
--   directly. The function only answers for a pupil in the
--   caller's own school (or for the platform owner), only for
--   Approved links (Pending / Rejected links are never notified,
--   same rule as migration 0006), and only for Active logins.
create or replace function public.parent_profile_ids_for_student(p_student_id uuid)
returns setof uuid
language sql security definer set search_path = public as $$
  -- Resolve each linked parent's login by pointer or by the parent
  -- record's email, so a sickbay / bus alert still reaches a parent
  -- whose profile pointer is wrong (live bug 2026-12-07).
  select public.profile_id_for_parent(pc.parent_id)
  from public.parent_children pc
  join public.students s on s.id = pc.student_id
  where pc.student_id = p_student_id
    and pc.status is distinct from 'Pending'
    and pc.status is distinct from 'Rejected'
    and public.profile_id_for_parent(pc.parent_id) is not null
    and (
      public.is_platform_owner()
      or s.school_id = public.my_school_id()
    );
$$;

grant execute on function public.parent_profile_ids_for_student(uuid) to authenticated;

-- ---------------------------------------------------------------- audience_profile_ids: parents by pointer or email (0045)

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
        where pc.parent_id in (select public.parent_ids_for_profile(p.id))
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
