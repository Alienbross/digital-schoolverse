// Manager accounts (migration 0047): the platform owner creates a
// manager (name, email, password set at creation, like the school
// admin flow) and designates which schools they manage - one, several
// or all. A manager signs in like any other user and sees only their
// designated schools. The profile row and the assignments are made by
// the create_manager RPC (owner-only); the auth account is created
// first with the same throwaway-client flow as a school admin invite.
import { supabase } from "@/lib/supabase";
import { createAuthUserForInvite } from "@/lib/invites";
import type { ManagerSchool, Profile, School } from "@/lib/types";

export type ManagerRow = {
  profile: Profile;
  schools: ManagerSchool[];
  allSchools: boolean;
};

/** All managers with their assignments. Owner only - the RLS on
 *  profiles and manager_schools returns nothing for anyone else. */
export async function fetchManagers(): Promise<ManagerRow[]> {
  const { data: profs } = await supabase
    .from("profiles")
    .select("*")
    .eq("role", "manager")
    .order("created_at");
  const { data: rows } = await supabase
    .from("manager_schools")
    .select("*")
    .order("created_at");
  const list = (profs as Profile[]) ?? [];
  const assignments = (rows as ManagerSchool[]) ?? [];
  return list.map((p) => {
    const mine = assignments.filter((a) => a.manager_id === p.id);
    return {
      profile: p,
      schools: mine,
      allSchools: mine.some((a) => a.school_id === null),
    };
  });
}

/** Create a manager account: auth login first (throwaway client, so
 *  the owner's session is untouched), then the profile + assignments
 *  through the create_manager RPC. Never throws. */
export async function createManagerAccount(args: {
  name: string;
  email: string;
  password: string;
  schoolIds: string[];
  allSchools: boolean;
}): Promise<{ ok: boolean; error: string | null }> {
  const created = await createAuthUserForInvite({
    email: args.email,
    password: args.password,
  });
  if (!created.ok) {
    return {
      ok: false,
      error: `Could not create the login: ${created.error ?? "unknown error"}`,
    };
  }
  const { data, error } = await supabase.rpc("create_manager", {
    p_email: args.email.trim().toLowerCase(),
    p_name: args.name.trim(),
    p_school_ids: args.allSchools ? [] : args.schoolIds,
    p_all_schools: args.allSchools,
  });
  if (error) return { ok: false, error: error.message };
  const res = data as { ok: boolean; error: string | null } | null;
  if (!res) return { ok: false, error: "Could not create the manager." };
  if (!res.ok) {
    return {
      ok: false,
      error:
        res.error ??
        "Could not create the manager. The login was created - remove it in Supabase Authentication if you do not want it.",
    };
  }
  return { ok: true, error: null };
}

/** Replace a manager's designated schools. Owner only. */
export async function setManagerSchools(args: {
  managerId: string;
  schoolIds: string[];
  allSchools: boolean;
}): Promise<{ ok: boolean; error: string | null }> {
  const { error: delError } = await supabase
    .from("manager_schools")
    .delete()
    .eq("manager_id", args.managerId);
  if (delError) return { ok: false, error: delError.message };
  const rows: { manager_id: string; school_id: string | null }[] = args.allSchools
    ? [{ manager_id: args.managerId, school_id: null }]
    : args.schoolIds.map((school_id) => ({ manager_id: args.managerId, school_id }));
  if (rows.length === 0) return { ok: true, error: null };
  const { error } = await supabase.from("manager_schools").insert(rows);
  if (error) return { ok: false, error: error.message };
  return { ok: true, error: null };
}

/** Remove a manager entirely. Their auth login stays in Supabase
 *  Authentication - delete it there if it must not sign in again. */
export async function removeManager(
  managerId: string,
): Promise<{ ok: boolean; error: string | null }> {
  const { error } = await supabase.from("profiles").delete().eq("id", managerId);
  if (error) return { ok: false, error: error.message };
  return { ok: true, error: null };
}

/** The schools a manager is assigned to, by name, for display. */
export function managerSchoolNames(row: ManagerRow, schools: School[]): string {
  if (row.allSchools) return "All schools";
  const names = row.schools
    .map((a) => schools.find((s) => s.id === a.school_id)?.name)
    .filter((n): n is string => Boolean(n));
  return names.length > 0 ? names.join(", ") : "No schools assigned";
}
