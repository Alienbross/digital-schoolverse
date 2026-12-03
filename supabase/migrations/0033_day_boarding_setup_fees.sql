-- Digital SchoolVerse - migration 0033: day and boarding setup fees
-- Run in the Supabase SQL editor AFTER 0032_plan_split_premium_diamond.sql.
-- This migration does NOT edit any earlier migration.
--
-- What it does:
--   1. schools gains day_setup_fee and boarding_setup_fee (naira,
--      default 0 = unset). The admin sets both under School Setup;
--      no amounts are invented here - both start at 0, so no fee is
--      charged until the admin sets one.
--   2. students gains student_type ('day' | 'boarding', default
--      'day'): the pupil's type, set at registration / admission and
--      shown on the pupil record.
--   3. admission_applications gains student_type and
--      setup_fee_amount: the type the applicant picked and the setup
--      fee for that type at the time of applying.
--   4. register_self gains a 13-arg overload with one new optional
--      param (default keeps old callers working):
--        - p_student_type - 'day' or 'boarding'
--      It validates the type, then calls the 12-arg register_self
--      from migration 0031, so the approval rules are unchanged, and
--      stores the type on the pupil row on the manual (new pupil)
--      path only.
--   5. submit_admission_application gains a 17-arg overload with
--      two new optional params (defaults keep old callers working):
--        - p_student_type     - 'day' or 'boarding'
--        - p_setup_fee_amount - the setup fee for that type
--      The amount charged is the existing admission form fee (when
--      on) PLUS the setup fee for the pupil's type (when set). The
--      caller must pass the exact total, and the setup fee must match
--      the school's setting for that type, so the public form cannot
--      underpay. When both are 0 / off, the application is Free.
--      The test checkout is unchanged - no real money moves.
--   6. school_admission_settings returns the two setup fees, so the
--      public apply form can show the fee for the type picked.

-- ---------------------------------------------------------------- 1. setup fees on schools
alter table public.schools
  add column if not exists day_setup_fee numeric(12,2) not null default 0
    check (day_setup_fee >= 0);
alter table public.schools
  add column if not exists boarding_setup_fee numeric(12,2) not null default 0
    check (boarding_setup_fee >= 0);

-- ---------------------------------------------------------------- 2. student type on pupils
alter table public.students
  add column if not exists student_type text not null default 'day'
    check (student_type in ('day', 'boarding'));

-- ---------------------------------------------------------------- 3. student type + setup fee on applications
alter table public.admission_applications
  add column if not exists student_type text not null default 'day'
    check (student_type in ('day', 'boarding'));
alter table public.admission_applications
  add column if not exists setup_fee_amount numeric(12,2)
    check (setup_fee_amount is null or setup_fee_amount >= 0);

-- ---------------------------------------------------------------- 4. register_self: student type
-- New param has a default, so existing 12-arg callers keep working.
-- The 12-arg call below resolves to the migration 0031 function
-- (12 args, not 13), so this cannot recurse into itself.
create or replace function public.register_self(
  p_school_id uuid,
  p_role text,
  p_first_name text,
  p_last_name text,
  p_phone text,
  p_class_id uuid,
  p_pupils jsonb,
  p_student_id uuid default null,
  p_class_picks jsonb default '[]'::jsonb,
  p_date_of_birth date default null,
  p_gender text default null,
  p_guardian_contact text default null,
  p_student_type text default null
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_res jsonb;
  v_student_id uuid;
begin
  if p_student_type is not null and p_student_type not in ('day', 'boarding') then
    return jsonb_build_object('ok', false, 'error', 'Pick Day or Boarding for the pupil type.');
  end if;

  v_res := public.register_self(
    p_school_id, p_role, p_first_name, p_last_name, p_phone,
    p_class_id, p_pupils, p_student_id, p_class_picks,
    p_date_of_birth, p_gender, p_guardian_contact
  );
  if not coalesce((v_res ->> 'ok')::boolean, false) then
    return v_res;
  end if;

  v_student_id := (v_res ->> 'student_id')::uuid;
  -- Manual (new pupil) path only: store the type on the pupil row
  -- just made. A pre-verified claim keeps the file's own record
  -- untouched.
  if v_student_id is not null and p_role = 'student' and p_student_id is null
     and p_student_type is not null then
    update public.students
    set student_type = p_student_type
    where id = v_student_id;
  end if;

  return v_res;
end;
$$;

-- ---------------------------------------------------------------- 5. submit_admission_application: setup fee
-- Self-contained body (mirrors migration 0007) with the setup fee
-- added: the 15-arg function enforces its own amount check, so the
-- overload cannot call it. Reference generation and approval state
-- are the same as the 15-arg version.
create or replace function public.submit_admission_application(
  p_school_id uuid,
  p_child_first_name text,
  p_child_last_name text,
  p_class_id uuid,
  p_entry_term_id uuid,
  p_parent_name text,
  p_parent_phone text,
  p_parent_email text,
  p_previous_school text,
  p_notes text,
  p_source text,
  p_fee_status text,
  p_fee_amount numeric,
  p_fee_reference text,
  p_fee_channel text,
  p_student_type text default 'day',
  p_setup_fee_amount numeric default null
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_school public.schools%rowtype;
  v_ref text;
  v_seq int;
  v_id uuid;
  v_fee_status text := coalesce(nullif(trim(p_fee_status), ''), 'Free');
  v_student_type text := coalesce(nullif(trim(p_student_type), ''), 'day');
  v_form_fee numeric := 0;
  v_setup_fee numeric := 0;
  v_total numeric := 0;
begin
  select * into v_school from public.schools where id = p_school_id;
  if v_school.id is null then
    return jsonb_build_object('ok', false, 'error', 'School not found.');
  end if;

  if trim(coalesce(p_child_first_name, '')) = ''
     or trim(coalesce(p_child_last_name, '')) = '' then
    return jsonb_build_object('ok', false, 'error', 'Enter the child''s first and last name.');
  end if;

  if v_student_type not in ('day', 'boarding') then
    return jsonb_build_object('ok', false, 'error', 'Pick Day or Boarding for the pupil type.');
  end if;

  if p_class_id is not null and not exists (
    select 1 from public.classes c
    where c.id = p_class_id and c.school_id = p_school_id
  ) then
    return jsonb_build_object('ok', false, 'error', 'That class does not belong to this school.');
  end if;

  if p_entry_term_id is not null and not exists (
    select 1 from public.terms t
    where t.id = p_entry_term_id and t.school_id = p_school_id
  ) then
    return jsonb_build_object('ok', false, 'error', 'That term does not belong to this school.');
  end if;

  if v_fee_status not in ('Free', 'Paid', 'Unpaid') then
    return jsonb_build_object('ok', false, 'error', 'Unknown fee status.');
  end if;

  -- Amount charged: admission form fee (when on) + setup fee for
  -- the pupil's type (when set). Both start at 0, so nothing is
  -- charged until the admin sets a fee.
  if v_school.admission_fee_required and coalesce(v_school.admission_fee_amount, 0) > 0 then
    v_form_fee := v_school.admission_fee_amount;
  end if;
  v_setup_fee := case when v_student_type = 'boarding'
    then coalesce(v_school.boarding_setup_fee, 0)
    else coalesce(v_school.day_setup_fee, 0) end;
  if p_setup_fee_amount is not null and coalesce(p_setup_fee_amount, 0) <> v_setup_fee then
    return jsonb_build_object('ok', false, 'error', 'The setup fee does not match the school''s fee for that pupil type.');
  end if;
  v_total := v_form_fee + v_setup_fee;

  if v_total > 0 then
    if v_fee_status <> 'Paid' then
      return jsonb_build_object('ok', false, 'error', 'This school charges a fee for this application. Complete the test checkout first.');
    end if;
    if coalesce(p_fee_amount, 0) <> v_total then
      return jsonb_build_object('ok', false, 'error', 'The fee amount does not match the school''s fee for this application.');
    end if;
    select count(*) + 1 into v_seq
      from public.admission_applications
      where school_id = p_school_id and fee_reference is not null;
    p_fee_reference := 'ADM-PAY-' || extract(year from now())::text || '/' ||
                       lpad(v_seq::text, 4, '0');
  else
    v_fee_status := 'Free';
    p_fee_amount := null;
    p_fee_reference := null;
    p_fee_channel := null;
  end if;

  select count(*) + 1 into v_seq
    from public.admission_applications
    where school_id = p_school_id;
  v_ref := 'ADM-' || extract(year from now())::text || '/' ||
           lpad(v_seq::text, 4, '0');

  insert into public.admission_applications (
    school_id, reference, child_first_name, child_last_name,
    class_id, entry_term_id, parent_name, parent_phone, parent_email,
    previous_school, notes, source, status,
    fee_status, fee_amount, fee_reference, fee_channel,
    student_type, setup_fee_amount
  ) values (
    p_school_id, v_ref, trim(p_child_first_name), trim(p_child_last_name),
    p_class_id, p_entry_term_id,
    nullif(trim(coalesce(p_parent_name, '')), ''),
    nullif(trim(coalesce(p_parent_phone, '')), ''),
    nullif(trim(coalesce(p_parent_email, '')), ''),
    nullif(trim(coalesce(p_previous_school, '')), ''),
    nullif(trim(coalesce(p_notes, '')), ''),
    coalesce(nullif(trim(p_source), ''), 'Online form'),
    'Submitted',
    v_fee_status, p_fee_amount,
    nullif(trim(coalesce(p_fee_reference, '')), ''),
    p_fee_channel,
    v_student_type, v_setup_fee
  )
  returning id into v_id;

  return jsonb_build_object(
    'ok', true,
    'application_id', v_id,
    'reference', v_ref,
    'fee_reference', p_fee_reference
  );
end;
$$;
grant execute on function public.submit_admission_application(uuid, text, text, uuid, uuid, text, text, text, text, text, text, text, numeric, text, text, text, numeric) to anon, authenticated;

-- ---------------------------------------------------------------- 6. public settings: setup fees
create or replace function public.school_admission_settings(p_slug text)
returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'ok', true,
    'school', jsonb_build_object(
      'id', s.id, 'slug', s.slug, 'name', s.name,
      'motto', s.motto, 'logo_url', s.logo_url
    ),
    'fee', jsonb_build_object(
      'required', s.admission_fee_required,
      'amount', s.admission_fee_amount
    ),
    'setup_fees', jsonb_build_object(
      'day', s.day_setup_fee,
      'boarding', s.boarding_setup_fee
    ),
    'current_term', (
      select jsonb_build_object('id', t.id, 'session', t.session, 'name', t.name)
      from public.terms t
      where t.school_id = s.id and t.is_current
      limit 1
    ),
    'terms', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'session', t.session, 'name', t.name, 'is_current', t.is_current
      ) order by t.created_at)
      from public.terms t where t.school_id = s.id
    ), '[]'::jsonb),
    'classes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'name', c.name, 'stage', c.stage, 'arm', c.arm
      ) order by c.name)
      from public.classes c where c.school_id = s.id
    ), '[]'::jsonb)
  )
  from public.schools s
  where s.slug = p_slug;
$$;
grant execute on function public.school_admission_settings(text) to anon, authenticated;
