// Parent identity resolution (migration 0051).
//
// A parent's login can point at a parents row that is not the one
// holding their child's Approved link: register_self used to insert
// a fresh parents row on every registration instead of reusing the
// row already on file for that email, so the profile's single
// parent_id pointer can aim at a duplicate row while the link sits
// under the older one (live bug 2026-12-07: Ngozi Obi). Every lookup
// below resolves through the 0051 RPCs, which match by the pointer
// OR by the login email, so a wrong pointer stops orphaning the
// parent. Each helper falls back to the old direct read when the
// RPC is not there yet (the migration has not run live), so the
// pages behave exactly as before until the migration lands - they
// never break on deploy order.

import { supabase } from "@/lib/supabase";

/** Approved child ids for the signed-in parent, across every parent
 *  record belonging to them - not just the one the profile points
 *  at. Pending / Rejected links are never children yet. */
export async function fetchMyApprovedChildIds(parentId: string): Promise<string[]> {
  try {
    const { data, error } = await supabase.rpc("my_approved_child_ids");
    if (!error && data) {
      return ((data as { student_id: string }[] | null) ?? []).map((r) => r.student_id);
    }
  } catch {
    /* fall through to the direct read */
  }
  const { data } = await supabase
    .from("parent_children")
    .select("student_id")
    .eq("parent_id", parentId)
    .eq("status", "Approved");
  return ((data as { student_id: string }[] | null) ?? []).map((l) => l.student_id);
}

/** Login profile ids for a set of parent records, keyed by parent
 *  record id. A parent whose profile pointer is wrong is still
 *  found, by the parent record's email. */
export async function fetchParentProfileIds(parentIds: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (parentIds.length === 0) return map;
  try {
    const { data, error } = await supabase.rpc("parent_profiles_for_parent_ids", {
      p_parent_ids: parentIds,
    });
    if (!error && data) {
      for (const r of (data as { parent_id: string; profile_id: string }[] | null) ?? []) {
        map.set(r.parent_id, r.profile_id);
      }
      return map;
    }
  } catch {
    /* fall through to the direct read */
  }
  const { data } = await supabase
    .from("profiles")
    .select("id, parent_id")
    .in("parent_id", parentIds);
  for (const p of (data as { id: string; parent_id: string | null }[] | null) ?? []) {
    if (p.parent_id) map.set(p.parent_id, p.id);
  }
  return map;
}
