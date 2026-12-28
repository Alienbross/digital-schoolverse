// My duties (teacher view, migration 0055).
//
// The signed-in teacher's upcoming duties with a Seen button, the
// last 10 past duties, and swap requests (optional named
// replacement + reason) that the admin approves on the duty
// roster. Before migration 0055 runs live, this shows
// MIGRATION_MSG plainly instead of crashing.

"use client";

import { useEffect, useRef, useState } from "react";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { friendlyError } from "@/lib/friendly-error";
import {
  dutyWhen,
  ensureDutyReminders,
  isMissingTable,
  MIGRATION_MSG,
  type DutyAssignment,
  type DutyStaff,
  type DutySwap,
  type DutyType,
} from "@/lib/duty";
import {
  btnCls,
  Card,
  inputCls,
  labelCls,
  SearchSelect,
  Toast,
} from "@/components/ui";

type ToastState = { text: string; kind: "success" | "error" } | null;
type MyDuty = { row: DutyStaff; assignment: DutyAssignment };

function todayIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export default function MyDuties({
  schoolId,
  teacherId,
  teacherNames,
}: {
  schoolId: string;
  teacherId: string | null;
  teacherNames: Record<string, string>;
}) {
  const [myRows, setMyRows] = useState<DutyStaff[]>([]);
  const [assignments, setAssignments] = useState<DutyAssignment[]>([]);
  const [types, setTypes] = useState<DutyType[]>([]);
  const [colleagues, setColleagues] = useState<DutyStaff[]>([]);
  const [swaps, setSwaps] = useState<DutySwap[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [migrationMissing, setMigrationMissing] = useState(false);
  const [toast, setToast] = useState<ToastState>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const [showPast, setShowPast] = useState(false);

  // Swap request form, one duty at a time.
  const [swapForId, setSwapForId] = useState<string | null>(null);
  const [swapTargetId, setSwapTargetId] = useState("");
  const [swapReason, setSwapReason] = useState("");

  const say = (text: string, kind: "success" | "error" = "success") =>
    setToast({ text, kind });

  const load = async () => {
    if (!schoolId || !teacherId) {
      setLoaded(true);
      return;
    }
    const staffRes = await supabase
      .from("duty_assignment_staff")
      .select("*")
      .eq("school_id", schoolId)
      .eq("teacher_id", teacherId);
    if (staffRes.error && isMissingTable(staffRes.error)) {
      setMigrationMissing(true);
      setLoaded(true);
      return;
    }
    const rows = (staffRes.data as DutyStaff[] | null) ?? [];
    setMyRows(rows);
    const assignmentIds = [...new Set(rows.map((r) => r.assignment_id))];
    const [assignRes, typesRes, swapsRes, colleagueRes] = await Promise.all([
      assignmentIds.length > 0
        ? supabase
            .from("duty_assignments")
            .select("*")
            .eq("school_id", schoolId)
            .in("id", assignmentIds)
        : Promise.resolve({ data: [], error: null }),
      supabase.from("duty_types").select("*").eq("school_id", schoolId),
      supabase
        .from("duty_swap_requests")
        .select("*")
        .eq("school_id", schoolId)
        .eq("requester_teacher_id", teacherId)
        .order("created_at", { ascending: false })
        .limit(10),
      assignmentIds.length > 0
        ? supabase
            .from("duty_assignment_staff")
            .select("*")
            .eq("school_id", schoolId)
            .in("assignment_id", assignmentIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    const firstError =
      assignRes.error ?? typesRes.error ?? swapsRes.error ?? colleagueRes.error;
    if (firstError && isMissingTable(firstError)) {
      setMigrationMissing(true);
      setLoaded(true);
      return;
    }
    setMigrationMissing(false);
    setAssignments((assignRes.data as DutyAssignment[] | null) ?? []);
    setTypes((typesRes.data as DutyType[] | null) ?? []);
    setSwaps((swapsRes.data as DutySwap[] | null) ?? []);
    setColleagues((colleagueRes.data as DutyStaff[] | null) ?? []);
    setLoaded(true);
  };

  useEffect(() => {
    if (isSupabaseConfigured && schoolId) {
      void ensureDutyReminders(schoolId);
      load();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schoolId, teacherId]);

  const typeNameOf = (id: string) =>
    types.find((t) => t.id === id)?.name ?? "Duty";
  const teacherName = (id: string) => teacherNames[id] ?? "A teacher";

  const duties: MyDuty[] = myRows
    .map((row) => ({
      row,
      assignment: assignments.find((a) => a.id === row.assignment_id),
    }))
    .filter((d): d is MyDuty => !!d.assignment);
  const byWhen = (x: MyDuty, y: MyDuty) =>
    x.assignment.duty_date.localeCompare(y.assignment.duty_date) ||
    (x.assignment.start_time ?? "").localeCompare(
      y.assignment.start_time ?? "",
    );
  const today = todayIso();
  const upcoming = duties
    .filter((d) => d.assignment.duty_date >= today)
    .sort(byWhen);
  const past = duties
    .filter((d) => d.assignment.duty_date < today)
    .sort((x, y) => byWhen(y, x))
    .slice(0, 10);

  const run = async (key: string, fn: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(key);
    try {
      await fn();
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };

  const markSeen = (duty: MyDuty) =>
    run(`seen-${duty.row.id}`, async () => {
      const ackedAt = new Date().toISOString();
      const { error } = await supabase
        .from("duty_assignment_staff")
        .update({ acked_at: ackedAt })
        .eq("id", duty.row.id);
      if (error) {
        say(
          isMissingTable(error)
            ? MIGRATION_MSG
            : friendlyError(error, "Could not mark that as seen. Please try again."),
          "error",
        );
        return;
      }
      setMyRows((prev) =>
        prev.map((r) => (r.id === duty.row.id ? { ...r, acked_at: ackedAt } : r)),
      );
      say("Marked as seen. Thank you.");
    });

  const openSwapForm = (assignmentId: string) => {
    setSwapForId(assignmentId);
    setSwapTargetId("");
    setSwapReason("");
  };

  const submitSwap = (duty: MyDuty) => {
    if (!teacherId) return;
    const alreadyPending = swaps.some(
      (s) => s.assignment_id === duty.assignment.id && s.status === "Pending",
    );
    if (alreadyPending) {
      say("You already have a swap request waiting for this duty.", "error");
      return;
    }
    void run(`swap-${duty.assignment.id}`, async () => {
      const { error } = await supabase.from("duty_swap_requests").insert({
        school_id: schoolId,
        assignment_id: duty.assignment.id,
        requester_teacher_id: teacherId,
        target_teacher_id: swapTargetId || null,
        reason: swapReason.trim() || null,
        status: "Pending",
      });
      if (error) {
        say(
          isMissingTable(error)
            ? MIGRATION_MSG
            : friendlyError(error, "Could not send the swap request. Please try again."),
          "error",
        );
        return;
      }
      say("Swap request sent. The admin will approve or decline it - you will be notified.");
      setSwapForId(null);
      setSwapTargetId("");
      setSwapReason("");
      await load();
    });
  };

  const targetOptions = [
    { value: "", label: "No one in mind yet" },
    ...Object.entries(teacherNames)
      .filter(([id]) => id !== teacherId)
      .map(([id, name]) => ({ value: id, label: name }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ];

  const dutyLine = (duty: MyDuty) => {
    const a = duty.assignment;
    const others = colleagues
      .filter((r) => r.assignment_id === a.id && r.teacher_id !== teacherId)
      .map((r) => teacherName(r.teacher_id));
    return (
      <>
        <strong>{typeNameOf(a.duty_type_id)}</strong>{" "}
        <span className="text-slate-500">
          {dutyWhen(a)}
          {a.location ? ` · ${a.location}` : ""}
        </span>
        {a.note && (
          <span className="block text-xs text-slate-500">{a.note}</span>
        )}
        {others.length > 0 && (
          <span className="block text-xs text-slate-500">
            With: {others.join(", ")}
          </span>
        )}
      </>
    );
  };

  return (
    <div className="space-y-4">
      <Toast
        message={toast?.text ?? null}
        kind={toast?.kind}
        onDismiss={() => setToast(null)}
      />
      <Card>
        <h2 className="mb-1 font-semibold">My duties</h2>
        <p className="mb-3 text-sm text-slate-500">
          Duties you are rostered for. Tap Seen so the admin knows you
          have it, and ask for a swap here if you cannot make one.
        </p>

        {!teacherId ? (
          <p className="text-sm text-slate-500">
            Your login is not linked to a teacher record yet - ask the
            school admin to link it, then sign in again to see your
            duties.
          </p>
        ) : migrationMissing ? (
          <p className="text-sm text-slate-600">{MIGRATION_MSG}</p>
        ) : !loaded ? (
          <p className="text-sm text-slate-500">Loading your duties...</p>
        ) : upcoming.length === 0 ? (
          <p className="text-sm text-slate-500">
            No upcoming duties. When the admin rosters you, the duty
            will show here and you will get a notification.
          </p>
        ) : (
          <ul className="space-y-2 text-sm">
            {upcoming.map((duty) => {
              const pendingSwap = swaps.some(
                (s) =>
                  s.assignment_id === duty.assignment.id &&
                  s.status === "Pending",
              );
              return (
                <li
                  key={duty.row.id}
                  className="rounded-lg bg-mist px-3 py-2"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>{dutyLine(duty)}</div>
                    {duty.row.acked_at ? (
                      <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-700">
                        Seen
                      </span>
                    ) : (
                      <button
                        className={btnCls}
                        disabled={busy !== null}
                        onClick={() => void markSeen(duty)}
                      >
                        {busy === `seen-${duty.row.id}`
                          ? "Saving..."
                          : "Seen"}
                      </button>
                    )}
                  </div>
                  <div className="mt-2">
                    {pendingSwap ? (
                      <p className="text-xs font-medium text-slate-500">
                        Swap request sent - waiting for the admin.
                      </p>
                    ) : swapForId === duty.assignment.id ? (
                      <div className="space-y-3 rounded-lg bg-white p-3">
                        <SearchSelect
                          label="Who could cover for you? (optional)"
                          value={swapTargetId}
                          onChange={setSwapTargetId}
                          options={targetOptions}
                          placeholder="No one in mind yet"
                        />
                        <div>
                          <label className={labelCls}>
                            Reason (optional)
                          </label>
                          <input
                            className={inputCls}
                            value={swapReason}
                            onChange={(e) => setSwapReason(e.target.value)}
                            placeholder="e.g. I have a hospital appointment"
                          />
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            className={btnCls}
                            disabled={busy !== null}
                            onClick={() => submitSwap(duty)}
                          >
                            {busy === `swap-${duty.assignment.id}`
                              ? "Sending..."
                              : "Send swap request"}
                          </button>
                          <button
                            className="rounded-lg border border-line px-4 py-2 text-sm font-semibold disabled:opacity-50"
                            disabled={busy !== null}
                            onClick={() => setSwapForId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        className="font-semibold text-royal disabled:opacity-50"
                        disabled={busy !== null}
                        onClick={() => openSwapForm(duty.assignment.id)}
                      >
                        Request a swap
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {teacherId && !migrationMissing && loaded && swaps.length > 0 && (
        <Card>
          <h2 className="mb-3 font-semibold">My swap requests</h2>
          <ul className="space-y-2 text-sm">
            {swaps.map((swap) => {
              const assignment = assignments.find(
                (a) => a.id === swap.assignment_id,
              );
              return (
                <li
                  key={swap.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-mist px-3 py-2"
                >
                  <span>
                    <strong>
                      {assignment
                        ? `${typeNameOf(assignment.duty_type_id)} - ${dutyWhen(assignment)}`
                        : "Duty"}
                    </strong>
                    {swap.target_teacher_id
                      ? ` · swap with ${teacherName(swap.target_teacher_id)}`
                      : ""}
                    {swap.reason ? (
                      <span className="block text-xs text-slate-500">
                        Reason: {swap.reason}
                      </span>
                    ) : null}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                      swap.status === "Approved"
                        ? "bg-green-100 text-green-700"
                        : swap.status === "Declined"
                          ? "bg-red-100 text-red-700"
                          : "bg-amber-100 text-amber-800"
                    }`}
                  >
                    {swap.status}
                  </span>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {teacherId && !migrationMissing && loaded && past.length > 0 && (
        <Card>
          <button
            className="flex w-full items-center justify-between text-left"
            onClick={() => setShowPast((v) => !v)}
            aria-expanded={showPast}
          >
            <span className="font-semibold">
              Past duties ({past.length})
            </span>
            <span className="text-sm font-semibold text-royal">
              {showPast ? "Hide" : "Show"}
            </span>
          </button>
          {showPast && (
            <ul className="mt-3 space-y-2 text-sm">
              {past.map((duty) => (
                <li
                  key={duty.row.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-mist px-3 py-2"
                >
                  <div>{dutyLine(duty)}</div>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                      duty.row.acked_at
                        ? "bg-green-100 text-green-700"
                        : "bg-slate-200 text-slate-600"
                    }`}
                  >
                    {duty.row.acked_at ? "Seen" : "Not seen"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}
