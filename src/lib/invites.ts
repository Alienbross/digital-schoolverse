import { createClient } from "@supabase/supabase-js";
import { supabase, supabaseAnonKey, supabaseUrl } from "@/lib/supabase";
import { PENDING_INVITE_KEY } from "@/lib/auth";
import { EMAIL_NOT_CONFIGURED, requestEmailSend } from "@/lib/email";
import type { Role, SchoolInvite } from "@/lib/types";

/** Create a Supabase Auth account for an invitee, without touching
 *  the currently signed-in user's session. A throwaway client with
 *  in-memory storage and no session persistence does the sign-up, so
 *  the owner's session in the main client is never disturbed.
 *  Relies on "Confirm email" being OFF in the project (as it is):
 *  the account exists immediately and the invitee can sign in with
 *  the password straight away - no confirmation email is involved.
 *  Never throws; returns ok=false with a plain message on failure
 *  (e.g. the email already has a login). */
export async function createAuthUserForInvite(args: {
  email: string;
  password: string;
}): Promise<{ ok: boolean; error: string | null }> {
  try {
    const memory: Record<string, string> = {};
    const throwaway = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storage: {
          getItem: (key: string) => memory[key] ?? null,
          setItem: (key: string, value: string) => {
            memory[key] = value;
          },
          removeItem: (key: string) => {
            delete memory[key];
          },
        },
      },
    });
    const { data, error } = await throwaway.auth.signUp({
      email: args.email.trim().toLowerCase(),
      password: args.password,
    });
    if (error) return { ok: false, error: error.message };
    if (!data.user) return { ok: false, error: "Could not create the login." };
    return { ok: true, error: null };
  } catch {
    return { ok: false, error: "Could not create the login." };
  }
}

/** An invite link is just the site URL + the token. The Mother Board
 *  shows this link and the owner can still share it by hand
 *  (WhatsApp, email, SMS) exactly as before. Live email sending
 *  plugs in here too: sendInviteEmail() below sends this link from
 *  the server (POST /api/email, Resend) when a key is configured,
 *  and the link itself keeps working either way. */
export function inviteLink(token: string, slug?: string | null) {
  const origin =
    typeof window !== "undefined" ? window.location.origin : "";
  // A school invite carries the school's path, so the person lands in
  // that school's portal: /greenfield/invite/<token>. Without a slug
  // it falls back to the plain /invite/<token> link.
  const path = slug ? `/${slug}/invite/${token}` : `/invite/${token}`;
  return `${origin}${path}`;
}

export function newInviteToken() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `inv-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Email an invite link to the invitee, via Resend (POST /api/email).
 *  The link itself is unchanged - it is still shown on screen to
 *  share by hand. With no key configured this returns sent: false
 *  and nothing is sent; the caller keeps showing the link instead.
 *  Never throws. */
export async function sendInviteEmail(args: {
  email: string;
  schoolName: string;
  role: Role;
  link: string;
}): Promise<{ sent: boolean; configured: boolean; error: string | null }> {
  const roleLabel = args.role.replace("_", " ");
  const subject = `Your Digital SchoolVerse invite - ${args.schoolName}`;
  const text =
    `Hello,\n\n` +
    `You have been invited to join ${args.schoolName} on Digital SchoolVerse as ${roleLabel}.\n\n` +
    `Open this link to accept the invite and set your password:\n${args.link}\n\n` +
    `The invite lasts 7 days. If you were not expecting this, you can ignore it.\n\n` +
    `Digital SchoolVerse`;
  const result = await requestEmailSend({
    kind: "invite",
    to: args.email.trim(),
    subject,
    text,
  });
  return {
    sent: result.sent,
    configured: result.configured,
    error: result.sent ? null : (result.error ?? EMAIL_NOT_CONFIGURED),
  };
}

export async function fetchInvite(token: string) {
  const { data, error } = await supabase
    .from("invites")
    .select("*")
    .eq("token", token)
    .maybeSingle();
  if (error) return { invite: null as SchoolInvite | null, error: error.message };
  return { invite: (data as SchoolInvite | null) ?? null, error: null };
}

export async function createInvite(input: {
  email: string;
  role: Role;
  schoolId: string;
  schoolName: string;
  createdBy: string | null;
  daysValid?: number;
  teacherId?: string | null;
  studentId?: string | null;
  parentId?: string | null;
  /** True when the auth account was already created (owner set the
   *  invitee's first password) - the accept page then sends them to
   *  sign in instead of asking for a password. */
  authCreated?: boolean;
}) {
  const token = newInviteToken();
  const expires = new Date(
    Date.now() + (input.daysValid ?? 7) * 24 * 60 * 60 * 1000,
  ).toISOString();
  const { data, error } = await supabase
    .from("invites")
    .insert({
      token,
      email: input.email.trim().toLowerCase(),
      role: input.role,
      school_id: input.schoolId,
      school_name: input.schoolName,
      teacher_id: input.teacherId ?? null,
      student_id: input.studentId ?? null,
      parent_id: input.parentId ?? null,
      created_by: input.createdBy,
      expires_at: expires,
      auth_created: input.authCreated ?? false,
    })
    .select("*")
    .single();
  if (error) return { invite: null as SchoolInvite | null, error: error.message };
  return { invite: data as SchoolInvite, error: null };
}

/** Find a still-pending invite for an email (optionally for one
 *  school). Used after sign-in: an invitee whose login was created
 *  at school creation never opened the invite link, so there is no
 *  token saved in the browser - the invite is found by email instead.
 *  RLS allows a signed-in user to read invites sent to their own
 *  email, so this works for the invitee themselves. */
export async function findPendingInviteForEmail(email: string, schoolId?: string | null) {
  let query = supabase
    .from("invites")
    .select("token, school_id")
    .eq("email", email.trim().toLowerCase())
    .eq("status", "Pending")
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(1);
  if (schoolId) query = query.eq("school_id", schoolId);
  const { data, error } = await query.maybeSingle();
  if (error) return { token: null as string | null, error: error.message };
  return {
    token: (data as { token: string } | null)?.token ?? null,
    error: null,
  };
}

/** Complete a pending invite by the invitee's email - the sign-in
 *  path for logins created at school creation. Returns ok=true when
 *  there was nothing to complete as well as when it completed. */
export async function completePendingInviteForEmail(
  email: string,
  schoolId?: string | null,
): Promise<{ ok: boolean; error: string | null }> {
  const found = await findPendingInviteForEmail(email, schoolId);
  if (found.error) return { ok: false, error: found.error };
  if (!found.token) return { ok: true, error: null };
  return completeInvite(found.token);
}

/** Finish an invite for the currently signed-in user: create their
 *  profile row from the invite and mark the invite Accepted.
 *  Returns ok=false with a plain message when anything is missing. */
export async function completeInvite(token: string) {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "You are not signed in yet." };

  const { invite, error: fetchError } = await fetchInvite(token);
  if (fetchError) return { ok: false, error: fetchError };
  if (!invite) return { ok: false, error: "Invite not found." };
  if (invite.status !== "Pending")
    return { ok: false, error: `This invite is ${invite.status.toLowerCase()}.` };
  if (new Date(invite.expires_at).getTime() < Date.now())
    return { ok: false, error: "This invite has expired." };
  if (invite.email.toLowerCase() !== (user.email ?? "").toLowerCase())
    return {
      ok: false,
      error: `This invite was sent to ${invite.email}. Sign in with that email.`,
    };

  const { data: existing } = await supabase
    .from("profiles")
    .select("id")
    .eq("id", user.id)
    .maybeSingle();
  if (!existing) {
    const { error: profileError } = await supabase.from("profiles").insert({
      id: user.id,
      email: user.email,
      display_name: (user.email ?? "").split("@")[0] || null,
      role: invite.role,
      school_id: invite.school_id,
      teacher_id: invite.teacher_id,
      student_id: invite.student_id,
      parent_id: invite.parent_id,
    });
    if (profileError)
      return { ok: false, error: `Could not create your profile: ${profileError.message}` };
  }

  const { error: updateError } = await supabase
    .from("invites")
    .update({ status: "Accepted", accepted_at: new Date().toISOString(), accepted_by: user.id })
    .eq("id", invite.id);
  if (updateError)
    return { ok: false, error: `Could not mark the invite accepted: ${updateError.message}` };

  try {
    localStorage.removeItem(PENDING_INVITE_KEY);
  } catch {
    /* ignore */
  }
  return { ok: true, error: null, invite };
}
