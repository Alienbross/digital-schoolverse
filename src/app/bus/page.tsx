"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import Bus from "@/components/workspace/bus";

/** School bus. Also renders under /<school-slug>/bus.
 *  Admin registers staff and riders, the driver assistant works
 *  the checklist, parents see their children's status. */
export default function BusPage() {
  const { schoolId, profile, loading: authLoading } = useAuth();
  const [childOptions, setChildOptions] = useState<{ id: string; label: string }[]>([]);

  useEffect(() => {
    if (!isSupabaseConfigured || authLoading || !schoolId || profile?.role !== "parent" || !profile.parent_id) return;
    (async () => {
      const { data: links } = await supabase
        .from("parent_children")
        .select("student_id")
        .eq("parent_id", profile.parent_id);
      const ids = ((links as { student_id: string }[] | null) ?? []).map((l) => l.student_id);
      if (ids.length === 0) return;
      const { data: st } = await supabase
        .from("students")
        .select("id, first_name, last_name, classes(name)")
        .in("id", ids);
      setChildOptions(
        ((st as { id: string; first_name: string; last_name: string; classes: { name: string } | null }[] | null) ?? []).map((s) => ({
          id: s.id,
          label: `${s.first_name} ${s.last_name}${s.classes?.name ? ` · ${s.classes.name}` : ""}`,
        })),
      );
    })();
  }, [authLoading, schoolId, profile?.role, profile?.parent_id]);

  const mode =
    profile?.role === "teacher"
      ? "assistant"
      : profile?.role === "parent"
        ? "parent"
        : "admin";
  return (
    <Bus
      schoolId={schoolId ?? ""}
      teacherId={profile?.teacher_id ?? null}
      parentId={profile?.parent_id ?? null}
      childOptions={childOptions}
      mode={mode}
    />
  );
}
