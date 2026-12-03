-- Digital SchoolVerse - migration 0034: incoming student transfers
-- Run in the Supabase SQL editor AFTER 0033_day_boarding_setup_fees.sql.
-- This migration does NOT edit any earlier migration.
--
-- What it does:
--   1. admission_applications gains transfer columns: is_transfer
--      (default false), transfer_reason and transfer_notes. The
--      existing previous_school column already holds the previous
--      school's name, so no new column is needed for it - a transfer
--      application fills previous_school in, with the reason and any
--      previous records / notes alongside.
--   2. students gains the same transfer mark: is_transfer,
--      transfer_previous_school, transfer_reason and transfer_notes,
--      copied from the application when the admin enrols the pupil
--      (see src/components/workspace/admissions.tsx). The record
--      stays marked as a transfer on the pupil record.
--   3. submit_admission_application gains a 19-arg overload with
--      two new optional params (defaults keep old callers working):
--        - p_is_transfer     - true when the child is transferring
--          in from another school
--        - p_transfer_reason - why the child is transferring
--        - p_transfer_notes  - previous records / notes from the
--          previous school
--      A transfer must name its previous school. The approval flow
--      is unchanged: the application still goes Submitted -> review
--      -> Offered -> Enrolled, and enrolment still copies the
--      transfer mark onto the pupil row.

-- ---------------------------------------------------------------- 1. transfer columns on applications
alter table public.admission_applications
  add column if not exists is_transfer boolean not null default false;
alter table public.admission_applications
  add column if not exists transfer_reason text;
alter table public.admission_applications
  add column if not exists transfer_notes text;

-- ---------------------------------------------------------------- 2. transfer mark on pupils
alter table public.students
  add column if not exists is_transfer boolean not null default false;
alter table public.students
  add column if not exists transfer_previous_school text;
alter table public.students
  add column if not exists transfer_reason text;
alter table public.students
  add column if not exists transfer_notes text;
create index if not exists students_transfer_idx
  on public.students(school_id, is_transfer) where is_transfer = true;

-- ---------------------------------------------------------------- 3. submit_admission_application: transfer
-- Self-contained body (mirrors the 17-arg version in 0033) with the
-- transfer fields added. The 17-arg function enforces its own
-- checks, so the overload cannot call it.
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
  p_setup_fee_amount numeric default null,
  p_is_transfer boolean default false,
  p_transfer_reason text default null,
  p_transfer_notes text default null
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
  v_is_transfer boolean := coalesce(p_is_transfer, false);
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

  -- A transfer must name the school the child is coming from.
  if v_is_transfer and trim(coalesce(p_previous_school, '')) = '' then
    return jsonb_build_object('ok', false, 'error', 'A transfer needs the previous school''s name.');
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
    student_type, setup_fee_amount,
    is_transfer, transfer_reason, transfer_notes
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
    v_student_type, v_setup_fee,
    v_is_transfer,
    nullif(trim(coalesce(p_transfer_reason, '')), ''),
    nullif(trim(coalesce(p_transfer_notes, '')), '')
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
grant execute on function public.submit_admission_application(uuid, text, text, uuid, uuid, text, text, text, text, text, text, text, numeric, text, text, text, numeric, boolean, text, text) to anon, authenticated;
