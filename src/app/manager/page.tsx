"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import type { School } from "@/lib/types";
import { schoolCounts } from "@/lib/mother-board";
import { SchoolLogo } from "@/components/school-logo";
import { Card, PageHeader } from "@/components/ui";

type Counts = { students: number; teachers: number; parents: number; openComplaints: number };

/** /manager - a manager's view of the Mother Board: only the schools
 *  the platform owner assigned to them. RLS (migration 0047) is what
 *  limits the list - this page only renders what the database returns.
 *  The platform owner can open it too, to preview what a manager sees. */
export default function ManagerSchools() {
  const { profile, loading } = useAuth();
  const [schools, setSchools] = useState<School[]>([]);
  const [counts, setCounts] = useState<Record<string, Counts>>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (loading) return;
    (async () => {
      const { data } = await supabase.from("schools").select("*").order("name");
      const list = (data as School[]) ?? [];
      setSchools(list);
      const next: Record<string, Counts> = {};
      for (const s of list) next[s.id] = await schoolCounts(s.id);
      setCounts(next);
      setLoaded(true);
    })();
  }, [loading]);

  const isManager = profile?.role === "manager";
  const isOwner = profile?.role === "platform_owner";

  if (loading || !loaded) {
    return <p className="text-sm text-slate-500">Loading your schools…</p>;
  }
  if (!isManager && !isOwner) {
    return (
      <div>
        <h1 className="text-2xl font-bold text-ink">Managers only</h1>
        <p className="mt-2 text-sm text-slate-500">
          This page is for manager accounts created by the platform owner.
          You are signed in as {profile?.role.replace("_", " ") ?? "a user without a manager account"}.
        </p>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="My Schools"
        sub="The schools the platform owner assigned to you. Open one to see its logins, invites and registers."
      />
      {schools.length === 0 ? (
        <Card>
          <p className="text-sm text-slate-500">
            No schools assigned to you yet. Ask the platform owner to assign
            schools to your manager account on the Mother Board.
          </p>
        </Card>
      ) : (
        <ul className="space-y-3">
          {schools.map((s) => {
            const c = counts[s.id];
            return (
              <li key={s.id}>
                <Card>
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <SchoolLogo name={s.name} logoUrl={s.logo_url} size={32} />
                      <span>
                        <strong>{s.name}</strong>{" "}
                        <span className="text-xs text-slate-500">
                          {s.plan} · {s.status}
                        </span>
                      </span>
                    </span>
                    <Link
                      href={`/manager/schools/${s.id}`}
                      className="shrink-0 font-semibold text-royal"
                    >
                      Control →
                    </Link>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    {c
                      ? `${c.students} pupils · ${c.teachers} teachers · ${c.parents} parents · ${c.openComplaints} open complaints`
                      : "…"}
                    {s.email ? ` · ${s.email}` : ""}
                  </p>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
