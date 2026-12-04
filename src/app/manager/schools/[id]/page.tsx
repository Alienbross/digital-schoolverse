"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { SchoolControlContent } from "@/components/mother-board/school-control";

/** /manager/schools/<id> - the same school control page the owner
 *  sees, with the owner-only controls hidden (managerView). The
 *  school must be one of the manager's assigned schools: the schools
 *  query below only ever returns assigned schools for a manager
 *  (RLS, migration 0047), so an unassigned school shows "not
 *  assigned" instead of the control page. */
export default function ManagerSchoolControl() {
  const params = useParams<{ id: string }>();
  const schoolId = params.id;
  const { profile, loading } = useAuth();
  const [allowed, setAllowed] = useState<boolean | null>(null);

  useEffect(() => {
    if (loading) return;
    if (profile?.role === "platform_owner") {
      setAllowed(true);
      return;
    }
    if (profile?.role !== "manager") {
      setAllowed(false);
      return;
    }
    (async () => {
      const { data } = await supabase
        .from("schools")
        .select("id")
        .eq("id", schoolId)
        .maybeSingle();
      setAllowed(Boolean(data));
    })();
  }, [loading, profile, schoolId]);

  if (allowed === null) {
    return <p className="text-sm text-slate-500">Loading…</p>;
  }
  if (!allowed) {
    return (
      <div>
        <p className="mb-4 text-sm">
          <Link href="/manager" className="font-semibold text-royal">
            ← My Schools
          </Link>
        </p>
        <h1 className="text-2xl font-bold text-ink">School not assigned to you</h1>
        <p className="mt-2 text-sm text-slate-500">
          This school is not one of the schools the platform owner
          assigned to your manager account.
        </p>
      </div>
    );
  }
  return (
    <div>
      <p className="mb-4 text-sm">
        <Link href="/manager" className="font-semibold text-royal">
          ← My Schools
        </Link>
      </p>
      <SchoolControlContent schoolId={schoolId} managerView />
    </div>
  );
}
