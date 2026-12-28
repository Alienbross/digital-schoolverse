// Staff clock-in card (migration 0056): today's date and live
// time, one big Clock In button, exact recorded time after.
// Staff can clock in at ANY time of day inside the school radius
// - resumption/grace only label On time vs Late. Clock Out shows
// only when the admin switched clock-out on; otherwise the
// clock-in record alone is complete. Location is read only when
// the button is tapped, never on page load.
//
// Avatar reminder: when the school AI avatar should prompt (from
// 30 minutes before resumption until the absent flag time, or
// resumption + 2 hours when no flag time is set; school days
// only, Saturday only when the timetable Saturday setting is on;
// never when already clocked in, on leave, or attendance off), a
// speech-bubble prompt with the avatar and a one-tap Clock In
// button shows above the card. Snooze 30 minutes or dismiss for
// today, stored on this device. The card re-checks every minute
// and when the tab becomes visible again.
//
// Before migration 0056 runs, or before the admin sets attendance
// up, the card says so plainly and nothing else is affected.

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import {
  STAFF_ATTENDANCE_MIGRATION_MSG,
  distanceM,
  fetchMyStaffRecord,
  fetchStaffSettings,
  getCurrentPosition,
  lagosDateLabel,
  lagosIsoDow,
  lagosNowMinutes,
  lagosTimeLabel,
  lagosToday,
  minutesLabel,
  staffClockIn,
  staffClockOut,
  timeToMinutes,
  type GeoFix,
  type StaffAttendanceRecord,
  type StaffAttendanceSettings,
} from "@/lib/staff-attendance";
import { fetchSaturday } from "@/lib/timetable";
import { AiAvatar } from "@/components/ai-avatar";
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
      saturdaySchool: boolean;
    };

const SNOOZE_KEY = "dsv-clockin-reminder-snooze";
const DISMISS_KEY = "dsv-clockin-reminder-dismissed";

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function storageSet(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable - prompt just shows again */
  }
}

export default function StaffClockCard() {
  const { schoolId, profile, pathSlug } = useAuth();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; kind: "success" | "error" } | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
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
    const [record, saturdaySchool] = await Promise.all([
      fetchMyStaffRecord(schoolId, profile.id, profile.teacher_id, lagosToday()),
      fetchSaturday(schoolId),
    ]);
    setState({ kind: "ready", settings, record, saturdaySchool });
  }, [schoolId, profile, isStaff]);

  useEffect(() => {
    void load();
  }, [load]);

  // Live clock (1s) + periodic re-check (60s and on tab visible)
  // so the avatar prompt appears/disappears on time without a
  // page reload. Cheap: one settings + one record read a minute.
  useEffect(() => {
    const tick = setInterval(() => setNowTick(Date.now()), 1000);
    const recheck = setInterval(() => void load(), 60000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(tick);
      clearInterval(recheck);
      document.removeEventListener("visibilitychange", onVisible);
    };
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
        // checks again and has the final say. Any time of day is
        // fine - only the radius gates clock-in.
        if (settings.latitude !== null && settings.longitude !== null) {
          const d = distanceM(settings.latitude, settings.longitude, fix.lat, fix.lng);
          if (d - fix.accuracy > settings.radius_m) {
            setBlocked(
              `You are about ${Math.round(d)} m from school, outside the ${settings.radius_m} m clock-in area. Move closer to school and try again - you can clock in any time today.`,
            );
            return;
          }
        }
      } else {
        // Location not required: still record it when the phone
        // gives it easily, but never block clock-in on it. Only
        // ask when permission was already granted.
        try {
          const perm = await navigator.permissions?.query({ name: "geolocation" });
          if (perm?.state === "granted") fix = await getCurrentPosition();
        } catch {
          fix = null;
        }
      }
      const record = action === "in" ? await staffClockIn(fix) : await staffClockOut(fix);
      setState({ ...state, record });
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

  const lagosNow = new Date(nowTick + 60 * 60 * 1000);
  const liveTime = lagosNow.toISOString().slice(11, 19);

  return (
    <div className="mb-4">
      {state.kind === "ready" && profile && (
        <AvatarClockPrompt
          state={state}
          profileId={profile.id}
          schoolId={schoolId}
          schoolSlug={pathSlug}
          firstName={profile.display_name?.split(" ")[0] ?? null}
          busy={busy}
          onClockIn={() => void doClock("in")}
        />
      )}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold">Staff attendance</h2>
            <p className="mt-1 text-sm text-slate-500">
              {lagosDateLabel()} - <span className="font-semibold text-ink">{liveTime}</span>
            </p>
            {state.kind === "loading" && (
              <p className="mt-1 text-sm text-slate-500">Checking today&apos;s clock-in...</p>
            )}
            {state.kind === "missing" && (
              <p className="mt-1 text-sm text-slate-500">{STAFF_ATTENDANCE_MIGRATION_MSG}</p>
            )}
            {state.kind === "not-set-up" && (
              <p className="mt-1 text-sm text-slate-500">
                Staff attendance is not set up yet. The school admin sets the school
                location and resumption time under Staff Attendance - it takes a minute.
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

/** The school AI avatar prompting a staff member who has not
 *  clocked in yet. Shows only inside the morning window on a
 *  school day; snooze/dismiss are per device per day. */
function AvatarClockPrompt({
  state,
  profileId,
  schoolId,
  schoolSlug,
  firstName,
  busy,
  onClockIn,
}: {
  state: Extract<LoadState, { kind: "ready" }>;
  profileId: string;
  schoolId: string | null;
  schoolSlug: string | null;
  firstName: string | null;
  busy: boolean;
  onClockIn: () => void;
}) {
  const [hiddenUntil, setHiddenUntil] = useState(0);
  const { settings, record, saturdaySchool } = state;

  if (record?.clock_in_at || record?.status === "on_leave") return null;
  const dow = lagosIsoDow();
  if (dow === 7 || (dow === 6 && !saturdaySchool)) return null;
  const resumption = timeToMinutes(settings.resumption_time) ?? 450;
  const flag = timeToMinutes(settings.absent_flag_time);
  const windowStart = resumption - 30;
  const windowEnd = flag !== null && flag > windowStart ? flag : resumption + 120;
  const nowMins = lagosNowMinutes();
  if (nowMins < windowStart || nowMins >= windowEnd) return null;
  if (Date.now() < hiddenUntil) return null;

  const today = lagosToday();
  if (storageGet(`${DISMISS_KEY}-${profileId}`) === today) return null;
  const snoozedUntil = Number(storageGet(`${SNOOZE_KEY}-${profileId}`) ?? 0);
  if (Number.isFinite(snoozedUntil) && Date.now() < snoozedUntil) return null;

  const late = nowMins > resumption + settings.grace_minutes;
  return (
    <div className="mb-3 flex items-start gap-3 rounded-2xl border border-line bg-mist p-3">
      <AiAvatar schoolId={schoolId} schoolSlug={schoolSlug} size={48} />
      <div className="min-w-0 flex-1">
        <p className="text-sm">
          {firstName ? `Good morning, ${firstName}. ` : "Good morning. "}
          {late
            ? `Resumption was ${minutesLabel(resumption)} and you have not clocked in yet. Tap Clock In now - you can clock in any time today while you are inside the school area.`
            : `Resumption is ${minutesLabel(resumption)}. When you arrive at school, tap Clock In so your time is recorded.`}
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClockIn}
            className="rounded-xl bg-royal px-5 py-2.5 text-sm font-bold text-white hover:bg-royal-dark disabled:opacity-50"
          >
            {busy ? "Reading your location..." : "Clock In now"}
          </button>
          <button
            type="button"
            className="rounded-xl border border-line bg-white px-3 py-2.5 text-sm font-semibold"
            onClick={() => {
              const until = Date.now() + 30 * 60 * 1000;
              storageSet(`${SNOOZE_KEY}-${profileId}`, String(until));
              setHiddenUntil(until);
            }}
          >
            Remind me in 30 minutes
          </button>
          <button
            type="button"
            className="rounded-xl border border-line bg-white px-3 py-2.5 text-sm font-semibold"
            onClick={() => {
              storageSet(`${DISMISS_KEY}-${profileId}`, today);
              setHiddenUntil(Date.now() + 24 * 60 * 60 * 1000);
            }}
          >
            Not today
          </button>
        </div>
      </div>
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
        .{" "}
        {settings.clock_out_enabled
          ? "Tap Clock Out when you leave."
          : "Done for today - no clock-out needed."}
      </p>
    );
  }
  return (
    <p className="mt-1 text-sm text-slate-500">
      Not clocked in yet today. Resumption {resumption}
      {settings.grace_minutes > 0 ? ` (grace ${settings.grace_minutes} min)` : ""}. You
      can clock in any time today
      {settings.location_required
        ? ` while you are within ${settings.radius_m} m of school.`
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
  const { settings, record } = state;
  if (record?.status === "on_leave" || record?.clock_out_at) return null;
  // Clock-out is optional per school: hidden unless admin enabled it.
  if (record?.clock_in_at && !settings.clock_out_enabled) return null;
  const action = record?.clock_in_at ? "out" : "in";
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void onClock(action)}
      className="w-full rounded-2xl bg-royal px-8 py-4 text-lg font-bold text-white hover:bg-royal-dark disabled:opacity-50 sm:w-auto"
    >
      {busy
        ? settings.location_required
          ? "Reading your location..."
          : "Saving..."
        : action === "in"
          ? "Clock In"
          : "Clock Out"}
    </button>
  );
}
