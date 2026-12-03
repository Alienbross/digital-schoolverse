-- 0041: mark invites whose auth account was already created.
-- When the platform owner sets a school admin's first password at
-- school creation, the auth user is created then (see
-- createAuthUserForInvite in src/lib/invites.ts) and the invite row
-- is flagged, so the accept page sends the admin to sign in instead
-- of asking them to choose a password (which would fail: the account
-- already exists). When the flag is false, the accept page works
-- exactly as before - the admin sets their own password there.
alter table public.invites
  add column if not exists auth_created boolean not null default false;
