// Staff attendance with GPS location clock-in (migration 0056).
//
// Location first (option 2, approved 2026-12-28); QR comes later -
// the method column and settings allowed_methods already reserve
// 'qr', so adding it needs no schema change.
//
// Clock-in/out go through the staff_clock_in / staff_clock_out
// RPCs: server timestamp (no backdating), server-side distance
// check from the submitted coordinates. Honest limit: phone GPS
// coordinates can be spoofed with a fake-GPS app - inherent to
// this method, not claimed otherwise.
//
// Accuracy rule (matches the RPC): accepted when
// distance - accuracy is within the radius; accuracy worse than
// 50 m flags the record low_accuracy for the admin board.
//
// Staff can clock in at ANY time of day inside the radius -
// resumption/grace only label On time vs Late, never block.
// Clock-out is optional per school (clock_out_enabled, default
// off); when off the button is hidden and the record is complete
// with clock-in alone. The platform owner can set a school's
// radius from the Mother Board (same settings row, last writer
// wins). The school AI avatar prompts staff who have not clocked
// in: in-app bubble in the clock card, plus one bell + push per
// staff member per day claimed on-load after resumption + grace
// (claim_clockin_reminders, no cron - if nobody opens the portal
// that morning, the push does not send that day).
//
// Notifications: the staff member gets an on-screen confirmation
// (toast with time + On time/Late) - no bell/push to self, that
// would just buzz their own phone. Admins get one morning
// late/absent summary per weekday after the absent flag time,
// bell + phone push, claimed on-load (no cron in this project):
// whoever opens the portal first claims the day stamp and sends.
// If nobody opens the portal that morning, no summary sends.
//
// Before migration 0056 runs live, every read/write here fails
// soft with MIGRATION_MSG - the normal portal never crashes.

import { supabase } from "@/lib/supabase";
import { notifyWithPush } from "@/lib/push";
import { aiAvatarLabel } from "@/lib/ai-avatar";

export const STAFF_ATTENDANCE_MIGRATION_MSG =
  "Staff attendance is not switched on yet. Ask the platform owner to run the latest database update (0056), then try again.";

export type StaffAttendanceSettings = {
  school_id: string;
  enabled: boolean;
  resumption_time: string;
  grace_minutes: number;
  closing_time: string | null;
  absent_flag_time: string | null;
  latitude: number | null;
  longitude: number | null;
  radius_m: number;
  location_required: boolean;
  clock_out_enabled: boolean;
  allowed_methods: string[];
  morning_summary_sent_on: string | null;
  clockin_reminder_sent_on: string | null;
};

export type StaffAttendanceRecord = {
  id: string;
  school_id: string;
  teacher_id: string | null;
  profile_id: string | null;
  attendance_date: string;
  clock_in_at: string | null;
  clock_out_at: string | null;
  clock_in_latitude: number | null;
  clock_in_longitude: number | null;
  clock_in_distance_m: number | null;
  clock_in_accuracy_m: number | null;
  clock_out_latitude: number | null;
  clock_out_longitude: number | null;
  clock_out_distance_m: number | null;
  clock_out_accuracy_m: number | null;
  low_accuracy: boolean;
  method: "location" | "manual" | "qr";
  status: "on_time" | "late" | "on_leave" | "absent";
  late_minutes: number;
  note: string | null;
  admin_adjusted_by: string | null;
  admin_adjusted_at: string | null;
  admin_adjusted_reason: string | null;
};

export function isStaffAttendanceMissing(
  error: { message?: string; code?: string } | null,
): boolean {
  if (!error) return false;
  const m = (error.message ?? "").toLowerCase();
  return (
    error.code === "42P01" ||
    error.code === "PGRST202" ||
    error.code === "PGRST205" ||
    m.includes("does not exist") ||
    m.includes("could not find the table") ||
    m.includes("could not find the function") ||
    m.includes("staff_attendance")
  );
}

/** Today in Africa/Lagos as yyyy-mm-dd (portal users are Lagos). */
export function lagosToday(): string {
  return new Date(Date.now() + 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Current Lagos wall-clock minutes since midnight. */
export function lagosNowMinutes(): number {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/** "07:30:00" or "07:30" -> minutes since midnight, null if unset. */
export function timeToMinutes(t: string | null): number | null {
  if (!t) return null;
  const [h, m] = t.slice(0, 5).split(":").map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
}

/** ISO timestamp -> Lagos "07:42". */
export function lagosTimeLabel(iso: string | null): string {
  if (!iso) return "-";
  return new Date(new Date(iso).getTime() + 60 * 60 * 1000)
    .toISOString()
    .slice(11, 16);
}

/** Minutes since midnight -> "07:42". */
export function minutesLabel(mins: number): string {
  const total = Math.round(mins);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Haversine distance in metres (same formula as the RPC). */
export function distanceM(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(a));
}

export type GeoFix = { lat: number; lng: number; accuracy: number };

/**
 * Read the phone location - only ever called from a tap, never on
 * page load. Rejects with a plain-language message.
 */
export function getCurrentPosition(): Promise<GeoFix> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      reject(new Error("This device cannot share its location. Try a phone with location turned on, or ask your school admin to mark you in."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy ?? 0,
        }),
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          reject(new Error("Location is blocked for this app. Allow location in your browser or phone settings for this site, then tap Clock In again. If you cannot, ask your school admin to mark you in."));
        } else if (err.code === err.TIMEOUT) {
          reject(new Error("Your location took too long to read. Step outside or near a window for a clearer signal, then try again."));
        } else {
          reject(new Error("Your location could not be read. Turn on location (GPS) on your phone, then try again."));
        }
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 },
    );
  });
}

export async function fetchStaffSettings(
  schoolId: string,
): Promise<{ settings: StaffAttendanceSettings | null; missing: boolean }> {
  const { data, error } = await supabase
    .from("staff_attendance_settings")
    .select("*")
    .eq("school_id", schoolId)
    .maybeSingle();
  if (error) return { settings: null, missing: isStaffAttendanceMissing(error) };
  return { settings: (data as StaffAttendanceSettings | null) ?? null, missing: false };
}

export async function fetchMyStaffRecord(
  schoolId: string,
  profileId: string,
  teacherId: string | null,
  date: string,
): Promise<StaffAttendanceRecord | null> {
  let q = supabase
    .from("staff_attendance")
    .select("*")
    .eq("school_id", schoolId)
    .eq("attendance_date", date);
  q = teacherId
    ? q.or(`profile_id.eq.${profileId},teacher_id.eq.${teacherId}`)
    : q.eq("profile_id", profileId);
  const { data, error } = await q.limit(1);
  if (error) return null;
  return ((data as StaffAttendanceRecord[] | null)?.[0] ?? null) as StaffAttendanceRecord | null;
}

async function clockRpc(
  fn: "staff_clock_in" | "staff_clock_out",
  fix: GeoFix | null,
): Promise<StaffAttendanceRecord> {
  const { data, error } = await supabase.rpc(fn, {
    p_lat: fix?.lat ?? null,
    p_lng: fix?.lng ?? null,
    p_accuracy: fix?.accuracy ?? null,
  });
  if (error) {
    throw new Error(
      isStaffAttendanceMissing(error) ? STAFF_ATTENDANCE_MIGRATION_MSG : error.message,
    );
  }
  return data as StaffAttendanceRecord;
}

export function staffClockIn(fix: GeoFix | null): Promise<StaffAttendanceRecord> {
  return clockRpc("staff_clock_in", fix);
}

export function staffClockOut(fix: GeoFix | null): Promise<StaffAttendanceRecord> {
  return clockRpc("staff_clock_out", fix);
}

/**
 * Morning late/absent summary for admins. On-load claim-stamp
 * (claim_staff_attendance_summary): the first portal opened after
 * the absent flag time on a weekday claims the day and sends bell
 * + phone push to the school admins. Best-effort, never throws,
 * silent before migration 0056.
 */
export async function ensureStaffAttendanceSummary(schoolId: string): Promise<void> {
  try {
    const { data, error } = await supabase.rpc("claim_staff_attendance_summary", {
      p_school_id: schoolId,
    });
    if (error || !data) return;
    const out = data as {
      claimed?: boolean;
      late?: string[];
      absent?: string[];
      admin_ids?: string[];
    };
    if (!out.claimed || !out.admin_ids?.length) return;
    const late = out.late ?? [];
    const absent = out.absent ?? [];
    const parts: string[] = [];
    parts.push(
      late.length
        ? `Late (${late.length}): ${late.join(", ")}.`
        : "Nobody late so far.",
    );
    parts.push(
      absent.length
        ? `Not in yet (${absent.length}): ${absent.join(", ")}.`
        : "Everybody is in or on leave.",
    );
    await notifyWithPush({
      schoolId,
      recipientIds: out.admin_ids,
      kind: "staff_attendance",
      title: "Staff attendance this morning",
      body: parts.join(" "),
      link: "/staff-attendance",
    });
  } catch {
    // Summary is best-effort on load.
  }
}

/** Lagos weekday: 1 = Monday ... 7 = Sunday. */
export function lagosIsoDow(): number {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  const dow = d.getUTCDay();
  return dow === 0 ? 7 : dow;
}

/** "Monday, 28 Dec 2026" for today in Lagos. */
export function lagosDateLabel(): string {
  return new Date(Date.now() + 60 * 60 * 1000).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Avatar clock-in reminder push. On-load claim-stamp
 * (claim_clockin_reminders): first portal opened at/after
 * resumption + grace on a school day claims the day and sends
 * one bell + phone push to each staff member not yet clocked in
 * and not on leave, worded from the school AI avatar. Max one
 * per staff member per day. Best-effort, never throws, silent
 * before migration 0056.
 */
export async function ensureClockInReminders(schoolId: string): Promise<void> {
  try {
    const { data, error } = await supabase.rpc("claim_clockin_reminders", {
      p_school_id: schoolId,
    });
    if (error || !data) return;
    const out = data as {
      claimed?: boolean;
      recipient_ids?: string[];
      ai_avatar?: string | null;
      resumption_time?: string;
    };
    if (!out.claimed || !out.recipient_ids?.length) return;
    const avatar = aiAvatarLabel(out.ai_avatar);
    await notifyWithPush({
      schoolId,
      recipientIds: out.recipient_ids,
      kind: "staff_attendance",
      title: `${avatar} reminder: you have not clocked in today`,
      body: `Resumption was ${out.resumption_time ?? "this morning"}. Open the portal at school and tap Clock In - you can clock in any time today while you are inside the school area.`,
      link: "/staff-attendance",
    });
  } catch {
    // Reminder is best-effort on load.
  }
}
