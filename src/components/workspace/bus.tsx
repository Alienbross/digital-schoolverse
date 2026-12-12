// School bus (migration 0038).
//
// Admin: register staff as Driver / Driver assistant, and upload
// the list of pupils taking the bus.
// Driver assistant: today's checklist - mark each pupil picked up
// in the morning and dropped in the afternoon. Each mark alerts
// the pupil's parents in-portal.
// Parent: today's bus status for their own children.

"use client";

import { useEffect, useState } from "react";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { useAuth, useCanManage } from "@/lib/auth";
import { todayStr } from "@/lib/roles";
import { ensureBusTrip, markBusPupil, type BusDirection } from "@/lib/bus";
import { btnCls, Card, ConfigBanner, inputCls, labelCls, PageHeader } from "@/components/ui";

type BusStaffRow = {
  id: string;
  teacher_id: string;
  bus_role: string;
};

type BusRiderRow = {
  id: string;
  student_id: string;
  route_name: string | null;
};

type BusMarkRow = {
  id: string;
  student_id: string;
  status: string;
  marked_at: string;
};

export default function Bus({
  schoolId,
  teacherId,
  parentId,
  childOptions,
  mode,
}: {
  schoolId: string;
  teacherId?: string | null;
  parentId?: string | null;
  childOptions?: { id: string; label: string }[];
  mode: "admin" | "assistant" | "parent";
}) {
  const { profile } = useAuth();
  const canManage = useCanManage();
  const isAdmin = mode === "admin" && canManage;
  const [staff, setStaff] = useState<BusStaffRow[]>([]);
  const [riders, setRiders] = useState<BusRiderRow[]>([]);
  const [teachers, setTeachers] = useState<{ id: string; first_name: string; last_name: string; role: string }[]>([]);
  const [students, setStudents] = useState<{ id: string; first_name: string; last_name: string; admission_no: string; class_id: string | null }[]>([]);
  const [classes, setClasses] = useState<{ id: string; name: string }[]>([]);
  const [marks, setMarks] = useState<BusMarkRow[]>([]);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  // Admin forms.
  const [staffTeacher, setStaffTeacher] = useState("");
  const [staffRole, setStaffRole] = useState("Driver assistant");
  const [riderStudent, setRiderStudent] = useState("");
  const [routeName, setRouteName] = useState("");
  // Checklist.
  const [direction, setDirection] = useState<BusDirection>("Morning");
  const [tripDate, setTripDate] = useState(todayStr());
  const [tripId, setTripId] = useState("");

  const [loaded, setLoaded] = useState(false);
  const load = async () => {
    if (!schoolId) return;
    // Load staff, riders and names together: rendering the staff
    // list before the names arrived showed "Unknown staff".
    // Display names come from the school_people RPC (migration 0040):
    // direct client reads of teachers / students / classes can be
    // blocked by RLS, so names are resolved server-side.
    const [{ data: st }, { data: r }, { data: people }] = await Promise.all([
      supabase.from("bus_staff").select("*").eq("school_id", schoolId).order("bus_role"),
      supabase.from("bus_riders").select("*").eq("school_id", schoolId).order("created_at"),
      supabase.rpc("school_people", { p_school_id: schoolId }),
    ]);
    setStaff((st as BusStaffRow[] | null) ?? []);
    setRiders((r as BusRiderRow[] | null) ?? []);
    const p = (people as {
      teachers?: typeof teachers;
      students?: typeof students;
      classes?: typeof classes;
    } | null) ?? {};
    setTeachers(p.teachers ?? []);
    setStudents(p.students ?? []);
    setClasses(p.classes ?? []);
    setLoaded(true);
  };

  const loadMarks = async (trip: string) => {
    if (!trip) {
      setMarks([]);
      return;
    }
    const { data } = await supabase.from("bus_marks").select("*").eq("trip_id", trip).order("marked_at");
    setMarks((data as BusMarkRow[] | null) ?? []);
  };

  useEffect(() => {
    if (isSupabaseConfigured) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schoolId]);

  useEffect(() => {
    if (mode !== "assistant" && mode !== "parent") return;
    (async () => {
      // Parent view shows both directions for today: read the trips
      // that exist (parents do not create trips - only bus staff do).
      if (mode === "parent") {
        const { data: trips } = await supabase
          .from("bus_trips")
          .select("id")
          .eq("school_id", schoolId)
          .eq("trip_date", tripDate);
        const tripIds = ((trips as { id: string }[] | null) ?? []).map((t) => t.id);
        if (tripIds.length === 0) {
          setMarks([]);
          return;
        }
        const { data } = await supabase.from("bus_marks").select("*").in("trip_id", tripIds);
        setMarks((data as BusMarkRow[] | null) ?? []);
        return;
      }
      const res = await ensureBusTrip(schoolId, tripDate, direction, profile?.id ?? null);
      if (res.ok && res.tripId) {
        setTripId(res.tripId);
        loadMarks(res.tripId);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schoolId, tripDate, direction, mode]);

  const teacherName = (id: string) => {
    const t = teachers.find((x) => x.id === id);
    return t ? `${t.first_name} ${t.last_name} (${t.role})` : "Unknown staff";
  };
  const studentName = (id: string) => {
    const s = students.find((x) => x.id === id);
    return s ? `${s.first_name} ${s.last_name}` : "Unknown pupil";
  };
  const className = (id: string | null) =>
    classes.find((c) => c.id === id)?.name ?? "-";
  const myBusRole = teacherId
    ? staff.find((s) => s.teacher_id === teacherId)?.bus_role ?? null
    : null;
  const marked = (studentId: string) => marks.find((m) => m.student_id === studentId);

  const addStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!staffTeacher) {
      setMsg("Pick a staff member to register.");
      return;
    }
    setBusy(true);
    const { error } = await supabase.from("bus_staff").upsert(
      { school_id: schoolId, teacher_id: staffTeacher, bus_role: staffRole },
      { onConflict: "school_id,teacher_id,bus_role" },
    );
    setMsg(error ? `Could not register: ${error.message}` : `${teacherName(staffTeacher)} registered as ${staffRole}.`);
    setBusy(false);
    if (!error) {
      setStaffTeacher("");
      load();
    }
  };

  const removeStaff = async (id: string) => {
    const { error } = await supabase.from("bus_staff").delete().eq("id", id);
    setMsg(error ? `Could not remove: ${error.message}` : "Staff removed from the bus team.");
    if (!error) load();
  };

  const addRider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!riderStudent) {
      setMsg("Pick a pupil to add to the bus list.");
      return;
    }
    setBusy(true);
    const { error } = await supabase.from("bus_riders").upsert(
      { school_id: schoolId, student_id: riderStudent, route_name: routeName.trim() || null },
      { onConflict: "school_id,student_id" },
    );
    setMsg(error ? `Could not add: ${error.message}` : `${studentName(riderStudent)} added to the bus list.`);
    setBusy(false);
    if (!error) {
      setRiderStudent("");
      load();
    }
  };

  const removeRider = async (id: string) => {
    const { error } = await supabase.from("bus_riders").delete().eq("id", id);
    setMsg(error ? `Could not remove: ${error.message}` : "Pupil removed from the bus list.");
    if (!error) load();
  };

  const mark = async (studentId: string) => {
    if (!tripId) return;
    setBusy(true);
    const res = await markBusPupil({
      schoolId,
      tripId,
      studentId,
      pupilName: studentName(studentId),
      direction,
      markedBy: profile?.id ?? null,
    });
    setMsg(
      res.ok
        ? res.error ?? `${studentName(studentId)} marked ${direction === "Morning" ? "picked up" : "dropped"} - parents alerted in-portal (${res.notified} parent login${res.notified === 1 ? "" : "s"}).`
        : `Could not mark: ${res.error ?? "unknown error"}`,
    );
    setBusy(false);
    if (res.ok) loadMarks(tripId);
  };

  const myChildren = (childOptions ?? []).map((c) => c.id);
  const parentRiders = riders.filter((r) => myChildren.includes(r.student_id));

  return (
    <div>
      <ConfigBanner />
      <PageHeader
        title="School bus"
        sub={
          isAdmin
            ? "Register the driver and driver assistant, and the pupils taking the bus."
            : mode === "assistant"
              ? "Today's bus checklist - mark each pupil picked up in the morning and dropped in the afternoon."
              : "Your children's bus pickup and drop-off today."
        }
      />
      {msg && <p className="mb-4 text-sm font-medium text-royal">{msg}</p>}

      {isAdmin && (
        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <h2 className="mb-1 font-semibold">Bus staff</h2>
            <p className="mb-3 text-sm text-slate-500">
              Register staff as the driver and the driver assistant. The
              assistant gets the checklist and marks each pupil.
            </p>
            <form onSubmit={addStaff} className="space-y-3">
              <div>
                <label className={labelCls}>Staff member</label>
                <select className={inputCls} value={staffTeacher} onChange={(e) => setStaffTeacher(e.target.value)}>
                  <option value="">- Choose staff -</option>
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>{t.first_name} {t.last_name} · {t.role}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Bus role</label>
                <select className={inputCls} value={staffRole} onChange={(e) => setStaffRole(e.target.value)}>
                  <option>Driver</option>
                  <option>Driver assistant</option>
                </select>
              </div>
              <button className={btnCls} disabled={busy}>Register bus staff</button>
            </form>
            <ul className="mt-3 space-y-2 text-sm">
              {!loaded ? (
                <li className="text-slate-500">Loading bus staff…</li>
              ) : staff.length === 0 ? (
                <li className="text-slate-500">No bus staff registered yet.</li>
              ) : (
                staff.map((s) => (
                  <li key={s.id} className="flex items-center justify-between rounded-lg bg-mist px-3 py-2">
                    <span><strong>{teacherName(s.teacher_id)}</strong> · {s.bus_role}</span>
                    <button className="font-semibold text-royal" onClick={() => removeStaff(s.id)}>Remove</button>
                  </li>
                ))
              )}
            </ul>
          </Card>
          <Card>
            <h2 className="mb-1 font-semibold">Bus pupils list</h2>
            <p className="mb-3 text-sm text-slate-500">
              The pupils taking the bus. Add each pupil here, with a route
              name if the bus runs more than one route.
            </p>
            <form onSubmit={addRider} className="space-y-3">
              <div>
                <label className={labelCls}>Pupil</label>
                <select className={inputCls} value={riderStudent} onChange={(e) => setRiderStudent(e.target.value)}>
                  <option value="">- Choose a pupil -</option>
                  {students.map((s) => (
                    <option key={s.id} value={s.id} disabled={riders.some((r) => r.student_id === s.id)}>
                      {s.first_name} {s.last_name} · {s.admission_no}{riders.some((r) => r.student_id === s.id) ? " (already on the list)" : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Route name (optional)</label>
                <input className={inputCls} value={routeName} onChange={(e) => setRouteName(e.target.value)} placeholder="e.g. Route A - Lekki" />
              </div>
              <button className={btnCls} disabled={busy}>Add to the bus list</button>
            </form>
            <ul className="mt-3 space-y-2 text-sm">
              {!loaded ? (
                <li className="text-slate-500">Loading bus pupils…</li>
              ) : riders.length === 0 ? (
                <li className="text-slate-500">No pupils on the bus list yet.</li>
              ) : (
                riders.map((r) => (
                  <li key={r.id} className="flex items-center justify-between rounded-lg bg-mist px-3 py-2">
                    <span>
                      <strong>{studentName(r.student_id)}</strong> · {className(students.find((s) => s.id === r.student_id)?.class_id ?? null)}
                      {r.route_name ? ` · ${r.route_name}` : ""}
                    </span>
                    <button className="font-semibold text-royal" onClick={() => removeRider(r.id)}>Remove</button>
                  </li>
                ))
              )}
            </ul>
          </Card>
        </div>
      )}

      {mode === "assistant" && (
        <Card>
          <h2 className="mb-1 font-semibold">Bus checklist</h2>
          {!loaded ? (
            <p className="text-sm text-slate-500">Loading the bus checklist…</p>
          ) : !teacherId || !myBusRole ? (
            <p className="text-sm text-slate-500">
              You are not registered as bus staff - ask the school admin to register you as Driver or Driver assistant first.
            </p>
          ) : (
            <div>
              <p className="mb-3 text-sm text-slate-500">
                Signed in as {teacherName(teacherId)} · {myBusRole}. Marking a
                pupil alerts their parents in-portal straight away.
              </p>
              <div className="mb-3 flex flex-wrap gap-2">
                <input className={inputCls} style={{ maxWidth: 180 }} type="date" value={tripDate} onChange={(e) => setTripDate(e.target.value)} />
                {(["Morning", "Afternoon"] as BusDirection[]).map((d) => (
                  <button
                    key={d}
                    onClick={() => setDirection(d)}
                    className={`rounded-full px-3 py-1.5 text-sm font-semibold ${direction === d ? "bg-royal text-white" : "border border-line bg-white text-slate-600"}`}
                  >
                    {d === "Morning" ? "Morning pickup" : "Afternoon drop-off"}
                  </button>
                ))}
              </div>
              {riders.length === 0 ? (
                <p className="text-sm text-slate-500">No pupils on the bus list yet - the admin adds them under School Bus.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {riders.map((r) => {
                    const m = marked(r.student_id);
                    return (
                      <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-mist px-3 py-2">
                        <span>
                          <strong>{studentName(r.student_id)}</strong> · {className(students.find((s) => s.id === r.student_id)?.class_id ?? null)}
                          {r.route_name ? ` · ${r.route_name}` : ""}
                        </span>
                        {m ? (
                          <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-700">
                            {m.status} · {new Date(m.marked_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                          </span>
                        ) : (
                          <button className={btnCls} disabled={busy || !tripId} onClick={() => mark(r.student_id)}>
                            Mark {direction === "Morning" ? "picked up" : "dropped"}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </Card>
      )}

      {mode === "parent" && (
        <Card>
          <h2 className="mb-3 font-semibold">Today - {tripDate}</h2>
          {!loaded ? (
            <p className="text-sm text-slate-500">Loading bus status…</p>
          ) : parentRiders.length === 0 ? (
            <p className="text-sm text-slate-500">None of your children are on the bus list.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {parentRiders.map((r) => {
                const morning = marks.find((m) => m.student_id === r.student_id && m.status === "Picked up");
                const afternoon = marks.find((m) => m.student_id === r.student_id && m.status === "Dropped");
                return (
                  <li key={r.id} className="rounded-lg bg-mist px-3 py-2">
                    <strong>{studentName(r.student_id)}</strong>
                    {r.route_name ? ` · ${r.route_name}` : ""}
                    <span className="block text-slate-600">
                      Morning pickup: {morning ? `Picked up at ${new Date(morning.marked_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "Not picked up yet"}
                    </span>
                    <span className="block text-slate-600">
                      Afternoon drop-off: {afternoon ? `Dropped at ${new Date(afternoon.marked_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "Not dropped yet"}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mt-3 text-xs text-slate-400">
            You also get an in-portal notification each time your child is picked up or dropped.
          </p>
        </Card>
      )}
    </div>
  );
}
