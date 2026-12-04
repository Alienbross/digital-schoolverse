"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import type { School } from "@/lib/types";
import { schoolCounts } from "@/lib/mother-board";
import { Card } from "@/components/ui";
import { CountUp } from "@/components/count-up";

type Row = {
  school: School;
  students: number;
  teachers: number;
  parents: number;
  openComplaints: number;
  feesCollected: number;
  invitesAccepted: number;
};

const emptyRow = (school: School): Row => ({
  school,
  students: 0,
  teachers: 0,
  parents: 0,
  openComplaints: 0,
  feesCollected: 0,
  invitesAccepted: 0,
});

async function loadRow(school: School): Promise<Row> {
  try {
    const c = await schoolCounts(school.id);
    const { data: pay } = await supabase
      .from("fee_payments")
      .select("amount")
      .eq("school_id", school.id);
    const collected = (pay ?? []).reduce((sum, r) => sum + Number((r as { amount: number }).amount || 0), 0);
    const { count: acc } = await supabase
      .from("invites")
      .select("*", { count: "exact", head: true })
      .eq("school_id", school.id)
      .eq("status", "Accepted");
    return { school, ...c, feesCollected: collected, invitesAccepted: acc ?? 0 };
  } catch {
    // One school's detail failing must never blank the whole page -
    // show that school with zeros and keep the rest.
    return emptyRow(school);
  }
}

async function loadLogins(): Promise<number> {
  // The direct profiles count reads 0 for the owner even though
  // profile rows exist (see migration 0044), so count server-side.
  // If the function has not been run live yet, fall back to the
  // direct count instead of failing the page.
  const { data, error } = await supabase.rpc("mother_board_logins_count");
  if (!error && typeof data === "number") return data;
  const { count } = await supabase.from("profiles").select("*", { count: "exact", head: true });
  return count ?? 0;
}

export default function MotherBoardAnalytics() {
  const [schools, setSchools] = useState<School[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [logins, setLogins] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    (async () => {
      // Schools first, on their own: the list and the Schools total
      // show as soon as this one query returns, even if a detail
      // query below is slow or fails.
      const { data: s, error: schoolsError } = await supabase.from("schools").select("*").order("name");
      if (!alive) return;
      if (schoolsError) {
        setError(`Could not load schools: ${schoolsError.message}`);
        setLoading(false);
        return;
      }
      const list = (s as School[]) ?? [];
      setSchools(list);
      // Per-school details in parallel, not one school after another,
      // so the page fills in fast; a failed school keeps zeros.
      const loaded = await Promise.all(list.map((school) => loadRow(school)));
      if (!alive) return;
      setRows(loaded);
      setLogins(await loadLogins());
      if (!alive) return;
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const totals = {
    schools: schools.length,
    logins,
    students: rows.reduce((sum, r) => sum + r.students, 0),
    fees: rows.reduce((sum, r) => sum + r.feesCollected, 0),
  };

  const fmt = (n: number) => `₦${n.toLocaleString()}`;
  const maxStudents = Math.max(1, ...rows.map((r) => r.students));

  return (
    <div>
      {error && <p className="mb-4 text-sm font-medium text-red-600">{error}</p>}
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { label: "Schools", value: totals.schools },
          { label: "Logins", value: totals.logins },
          { label: "Pupils (all schools)", value: totals.students },
          { label: "Fees collected (all schools)", value: fmt(totals.fees) },
        ].map((s) => (
          <Card key={s.label}>
            <p className="text-2xl font-bold text-royal">{typeof s.value === "number" ? <CountUp value={s.value} /> : s.value}</p>
            <p className="text-sm text-slate-500">{s.label}</p>
          </Card>
        ))}
      </div>

      <Card>
        <h2 className="mb-3 font-semibold">Per school</h2>
        <ul className="space-y-3 text-sm">
          {rows.map((r) => (
            <li key={r.school.id} className="rounded-lg bg-mist px-3 py-3">
              <div className="flex flex-wrap justify-between gap-2">
                <strong>{r.school.name}</strong>
                <span className="text-xs text-slate-500">{r.school.plan} · {r.school.status}</span>
              </div>
              <div className="mt-2 h-2 w-full rounded bg-white">
                <div className="dsv-bar h-2 rounded bg-royal" style={{ width: `${Math.round((r.students / maxStudents) * 100)}%` }} />
              </div>
              <p className="mt-2 text-xs text-slate-500">
                {r.students} pupils · {r.teachers} teachers · {r.parents} parents ·{" "}
                {r.openComplaints} open complaints · {fmt(r.feesCollected)} collected ·{" "}
                {r.invitesAccepted} invite(s) accepted
              </p>
            </li>
          ))}
          {loading && <li className="text-slate-400">Loading analytics…</li>}
          {!loading && !error && rows.length === 0 && <li className="text-slate-400">No schools yet.</li>}
        </ul>
        <p className="mt-3 text-xs text-slate-400">
          Fees collected sums recorded fee payments per school. Deeper
          analytics (at-risk pupils, attendance trends, fee collection over
          time) live in the Diamond analytics feature, ported next from the
          Muse portal.
        </p>
      </Card>
    </div>
  );
}
