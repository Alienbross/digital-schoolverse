// Staff clock-in card (migration 0056): today's status and one
// big Clock In / Clock Out button for teacher and school admin
// roles. Location is read only when the button is tapped, never
// on page load. Before migration 0056 runs, or before the admin
// sets attendance up, the card says so plainly and nothing else
// on the page is affected.

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import {
  STAFF_ATTENDANCE_MIGRATION_MSG,
  distanceM,
  fetchMyStaffRecord,
  fetchStaffSettings,
  getCurrentPosition,
  lagosTimeLabel,
  lagosToday,
  staffClockIn,
  staffClockOut,
  type GeoFix,
  type StaffAttendanceRecord,
  type StaffAttendanceSettings,
} from "@/lib/staff-attendance";
import { Card, Toast, msgErrorCls } from "@/components/ui";

type LoadState =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "not-set-up" }
  | { kind: "off" }
  | {
      kind: "ready";
      settings: StaffAttendanceSettings;
      record: StaffAttendanceRecord | null;
    };

export default function StaffClockCard() {
  const { schoolId, profile } = useAuth();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; kind: "success" | "error" } | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const busyRef = useRef(false);

  const isStaff = profile?.role === "teacher" || profile?.role === "school_admin";

  const load = useCallback(async () => {
    if (!schoolId || !profile || !isStaff) return;
    const { settings, missing } = await fetchStaffSettings(schoolId);
    if (missing) {
      setState({ kind: "missing" });
      return;
    }
    if (!settings) {
      setState({ kind: "not-set-up" });
      return;
    }
    if (!settings.enabled) {
      setState({ kind: "off" });
      return;
    }
    const record = await fetchMyStaffRecord(
      schoolId,
      profile.id,
      profile.teacher_id,
      lagosToday(),
    );
    setState({ kind: "ready", settings, record });
  }, [schoolId, profile, isStaff]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!isStaff) return null;

  const doClock = async (action: "in" | "out") => {
    if (busyRef.current || state.kind !== "ready") return;
    busyRef.current = true;
    setBusy(true);
    setBlocked(null);
    try {
      const { settings } = state;
      let fix: GeoFix | null = null;
      if (settings.location_required) {
        fix = await getCurrentPosition();
        // Friendly pre-check with the distance shown; the server
        // checks again and has the final say.
        if (settings.latitude !== null && settings.longitude !== null) {
          const d = distanceM(settings.latitude, settings.longitude, fix.lat, fix.lng);
          if (d - fix.accuracy > settings.radius_m) {
            setBlocked(
              `You are about ${Math.round(d)} m from school, outside the ${settings.radius_m} m clock-in area. Move closer to school and try again.`,
            );
            return;
          }
        }
      } else {
        // Location not required: still record it when the phone
        // gives it easily, but never block clock-in on it. Only
        // ask when permission was already granted, so no surprise
        // prompt.
        try {
          const perm = await navigator.permissions?.query({ name: "geolocation" });
          if (perm?.state === "granted") fix = await getCurrentPosition();
        } catch {
          fix = null;
        }
      }
      const record = action === "in" ? await staffClockIn(fix) : await staffClockOut(fix);
      setState({ kind: "ready", settings, record });
      if (action === "in") {
        const when = lagosTimeLabel(record.clock_in_at);
        setToast({
          text:
            record.status === "late"
              ? `Clocked in at ${when} - Late by ${record.late_minutes} minute${record.late_minutes === 1 ? "" : "s"}.`
              : `Clocked in at ${when} - On time.`,
          kind: "success",
        });
      } else {
        setToast({
          text: `Clocked out at ${lagosTimeLabel(record.clock_out_at)}. Thank you.`,
          kind: "success",
        });
      }
    } catch (e) {
      setToast({
        text: e instanceof Error ? e.message : "Clock-in could not be saved. Please try again.",
        kind: "error",
      });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="mb-4">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold">Staff attendance</h2>
            {state.kind === "loading" && (
              <p className="mt-1 text-sm text-slate-500">Checking today&apos;s clock-in...</p>
            )}
            {state.kind === "missing" && (
              <p className="mt-1 text-sm text-slate-500">{STAFF_ATTENDANCE_MIGRATION_MSG}</p>
            )}
            {state.kind === "not-set-up" && (
              <p className="mt-1 text-sm text-slate-500">
                Staff attendance is not set up yet. The school admin sets the resumption
                time and school location under Staff Attendance.
              </p>
            )}
            {state.kind === "off" && (
              <p className="mt-1 text-sm text-slate-500">
                Staff attendance is switched off for your school.
              </p>
            )}
            {state.kind === "ready" && <StatusLine state={state} />}
          </div>
          {state.kind === "ready" && <ClockButton state={state} busy={busy} onClock={doClock} />}
        </div>
        {blocked && <p className={`${msgErrorCls} mt-3`}>{blocked}</p>}
      </Card>
      <Toast
        message={toast?.text ?? null}
        kind={toast?.kind ?? "success"}
        onDismiss={() => setToast(null)}
      />
    </div>
  );
}

function StatusLine({
  state,
}: {
  state: Extract<LoadState, { kind: "ready" }>;
}) {
  const { settings, record } = state;
  const resumption = settings.resumption_time.slice(0, 5);
  if (record?.status === "on_leave") {
    return <p className="mt-1 text-sm text-slate-500">You are marked on leave today.</p>;
  }
  if (record?.clock_out_at) {
    return (
      <p className="mt-1 text-sm text-slate-500">
        In at {lagosTimeLabel(record.clock_in_at)} (
        {record.status === "late" ? `Late by ${record.late_minutes} min` : "On time"}),
        out at {lagosTimeLabel(record.clock_out_at)}. Done for today.
      </p>
    );
  }
  if (record?.clock_in_at) {
    return (
      <p className="mt-1 text-sm text-slate-500">
        Clocked in at {lagosTimeLabel(record.clock_in_at)} -{" "}
        {record.status === "late" ? `Late by ${record.late_minutes} min` : "On time"}
        {record.clock_in_distance_m !== null
          ? `, about ${record.clock_in_distance_m} m from the school point`
          : ""}
        . Resumption {resumption}.
      </p>
    );
  }
  return (
    <p className="mt-1 text-sm text-slate-500">
      Not clocked in yet today. Resumption {resumption}
      {settings.grace_minutes > 0 ? ` (grace ${settings.grace_minutes} min)` : ""}
      {settings.location_required
        ? `. You must be within ${settings.radius_m} m of school.`
        : "."}
    </p>
  );
}

function ClockButton({
  state,
  busy,
  onClock,
}: {
  state: Extract<LoadState, { kind: "ready" }>;
  busy: boolean;
  onClock: (action: "in" | "out") => Promise<void>;
}) {
  const { record } = state;
  if (record?.status === "on_leave" || record?.clock_out_at) return null;
  const action = record?.clock_in_at ? "out" : "in";
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void onClock(action)}
      className="rounded-xl bg-royal px-6 py-3 text-base font-bold text-white hover:bg-royal-dark disabled:opacity-50"
    >
      {busy
        ? state.settings.location_required
          ? "Reading your location..."
          : "Saving..."
        : action === "in"
          ? "Clock In"
          : "Clock Out"}
    </button>
  );
}
