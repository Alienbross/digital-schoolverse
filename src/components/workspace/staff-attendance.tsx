// Staff Attendance (admin board + settings, migration 0056).
//
// Admin: set resumption time, grace, closing and absent flag
// times, the school location and radius; see today's board
// (On time / Late / Absent / On leave), mark leave, adjust a
// record with a reason, weekly/monthly summary per staff member,
// and CSV export. Teachers opening this page see their own
// clock-in card and recent history instead.
//
// Plan gating: none. Staff attendance is on for every school
// once migration 0056 runs (Greenfield included) - no school is
// locked out silently. The admin can switch it off in settings.

"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { useAuth, useCanManage } from "@/lib/auth";
import { friendlyError } from "@/lib/friendly-error";
import type { Teacher } from "@/lib/types";
import {
  STAFF_ATTENDANCE_MIGRATION_MSG,
  distanceM,
  ensureStaffAttendanceSummary,
  fetchStaffSettings,
  getCurrentPosition,
  isStaffAttendanceMissing,
  lagosNowMinutes,
  lagosTimeLabel,
  lagosToday,
  minutesLabel,
  timeToMinutes,
  type StaffAttendanceRecord,
  type StaffAttendanceSettings,
} from "@/lib/staff-attendance";
import StaffClockCard from "@/components/workspace/staff-clock-card";
import {
  btnCls,
  Card,
  ConfigBanner,
  inputCls,
  labelCls,
  PageHeader,
  Toast,
  msgErrorCls,
  msgSuccessCls,
} from "@/components/ui";

type ToastState = { text: string; kind: "success" | "error" } | null;
type ProfileLite = {
  id: string;
  display_name: string | null;
  email: string;
  role: string;
  teacher_id: string | null;
};

const DEFAULT_SETTINGS: Omit<StaffAttendanceSettings, "school_id" | "morning_summary_sent_on" | "clockin_reminder_sent_on"> = {
  enabled: true,
  resumption_time: "07:30",
  grace_minutes: 10,
  closing_time: null,
  absent_flag_time: null,
  latitude: null,
  longitude: null,
  radius_m: 200,
  location_required: true,
  clock_out_enabled: false,
  allowed_methods: ["location", "manual"],
};

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function mondayOf(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const shift = (d.getUTCDay() + 6) % 7;
  return addDays(iso, -shift);
}
function dayLabel(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function downloadCsv(file: string, columns: string[], rows: Record<string, unknown>[]) {
  const csv = [
    columns.map(csvCell).join(","),
    ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(",")),
  ].join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = file;
  a.click();
  URL.revokeObjectURL(url);
}

type BoardRow = {
  key: string;
  name: string;
  teacherId: string | null;
  record: StaffAttendanceRecord | null;
  statusLabel: string;
};

export default function StaffAttendanceContent() {
  const { schoolId, profile, loading: authLoading } = useAuth();
  const canManage = useCanManage();
  const [missing, setMissing] = useState(false);
  const [settings, setSettings] = useState<StaffAttendanceSettings | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [profiles, setProfiles] = useState<ProfileLite[]>([]);
  const [date, setDate] = useState(lagosToday());
  const [records, setRecords] = useState<StaffAttendanceRecord[]>([]);
  const [summaryRange, setSummaryRange] = useState<"week" | "month">("week");
  const [summaryRecords, setSummaryRecords] = useState<StaffAttendanceRecord[]>([]);
  const [myHistory, setMyHistory] = useState<StaffAttendanceRecord[]>([]);
  const [toast, setToast] = useState<ToastState>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const showToast = (text: string, kind: "success" | "error" = "success") =>
    setToast({ text, kind });

  const loadBase = useCallback(async () => {
    if (!schoolId) return;
    const [{ settings: s, missing: m }, tRes, pRes] = await Promise.all([
      fetchStaffSettings(schoolId),
      supabase.from("teachers").select("*").eq("school_id", schoolId).order("last_name"),
      supabase
        .from("profiles")
        .select("id, display_name, email, role, teacher_id")
        .eq("school_id", schoolId),
    ]);
    setMissing(m);
    setSettings(s);
    setSettingsLoaded(true);
    setTeachers((tRes.data as Teacher[] | null) ?? []);
    setProfiles((pRes.data as ProfileLite[] | null) ?? []);
    if (canManage) void ensureStaffAttendanceSummary(schoolId);
  }, [schoolId, canManage]);

  const loadRecords = useCallback(async () => {
    if (!schoolId || missing) return;
    const { data, error } = await supabase
      .from("staff_attendance")
      .select("*")
      .eq("school_id", schoolId)
      .eq("attendance_date", date);
    if (error) {
      if (isStaffAttendanceMissing(error)) setMissing(true);
      return;
    }
    setRecords((data as StaffAttendanceRecord[] | null) ?? []);
  }, [schoolId, date, missing]);

  const summaryBounds = useMemo(() => {
    if (summaryRange === "week") {
      const from = mondayOf(date);
      return { from, to: addDays(from, 6) };
    }
    const from = `${date.slice(0, 8)}01`;
    const next = new Date(`${from}T00:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    return { from, to: addDays(next.toISOString().slice(0, 10), -1) };
  }, [summaryRange, date]);

  const loadSummary = useCallback(async () => {
    if (!schoolId || missing || !canManage) return;
    const { data, error } = await supabase
      .from("staff_attendance")
      .select("*")
      .eq("school_id", schoolId)
      .gte("attendance_date", summaryBounds.from)
      .lte("attendance_date", summaryBounds.to);
    if (!error) setSummaryRecords((data as StaffAttendanceRecord[] | null) ?? []);
  }, [schoolId, missing, canManage, summaryBounds]);

  useEffect(() => {
    if (isSupabaseConfigured && !authLoading) void loadBase();
  }, [authLoading, loadBase]);
  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);
  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  // Teacher view: my last 14 records.
  useEffect(() => {
    if (!schoolId || !profile || canManage || missing) return;
    (async () => {
      let q = supabase
        .from("staff_attendance")
        .select("*")
        .eq("school_id", schoolId)
        .order("attendance_date", { ascending: false })
        .limit(14);
      q = profile.teacher_id
        ? q.or(`profile_id.eq.${profile.id},teacher_id.eq.${profile.teacher_id}`)
        : q.eq("profile_id", profile.id);
      const { data } = await q;
      setMyHistory((data as StaffAttendanceRecord[] | null) ?? []);
    })();
  }, [schoolId, profile, canManage, missing]);

  const profileName = useCallback(
    (id: string | null) => {
      if (!id) return "";
      const p = profiles.find((x) => x.id === id);
      return p?.display_name || p?.email || "";
    },
    [profiles],
  );

  const board: BoardRow[] = useMemo(() => {
    const today = lagosToday();
    const flagMins =
      timeToMinutes(settings?.absent_flag_time ?? null) ??
      (settings
        ? (timeToMinutes(settings.resumption_time) ?? 0) + settings.grace_minutes
        : null);
    const labelFor = (r: StaffAttendanceRecord | null): string => {
      if (r?.status === "on_leave") return "On leave";
      if (r?.status === "absent") return "Absent";
      if (r?.clock_in_at) return r.status === "late" ? "Late" : "On time";
      if (date < today) return "Absent";
      if (date === today && flagMins !== null && lagosNowMinutes() >= flagMins)
        return "Absent";
      return "Not yet in";
    };
    const rows: BoardRow[] = teachers.map((t) => {
      const record = records.find((r) => r.teacher_id === t.id) ?? null;
      return {
        key: t.id,
        name: `${t.first_name} ${t.last_name}`,
        teacherId: t.id,
        record,
        statusLabel: labelFor(record),
      };
    });
    // Profile-only records (e.g. an admin with no teacher record).
    for (const r of records.filter((x) => !x.teacher_id)) {
      rows.push({
        key: r.id,
        name: profileName(r.profile_id) || "Staff member",
        teacherId: null,
        record: r,
        statusLabel: labelFor(r),
      });
    }
    return rows;
  }, [teachers, records, date, settings, profileName]);

  const summary = useMemo(() => {
    return teachers.map((t) => {
      const mine = summaryRecords.filter((r) => r.teacher_id === t.id);
      const present = mine.filter((r) => r.clock_in_at);
      const late = present.filter((r) => r.status === "late").length;
      const leave = mine.filter((r) => r.status === "on_leave").length;
      const inMins = present.map((r) => {
        const d = new Date(new Date(r.clock_in_at as string).getTime() + 3600000);
        return d.getUTCHours() * 60 + d.getUTCMinutes();
      });
      const avgIn = inMins.length
        ? minutesLabel(inMins.reduce((a, b) => a + b, 0) / inMins.length)
        : "-";
      const hours = mine.reduce((sum, r) => {
        if (!r.clock_in_at || !r.clock_out_at) return sum;
        return (
          sum +
          (new Date(r.clock_out_at).getTime() - new Date(r.clock_in_at).getTime()) /
            3600000
        );
      }, 0);
      return {
        teacherId: t.id,
        name: `${t.first_name} ${t.last_name}`,
        present: present.length,
        late,
        leave,
        avgIn,
        hours: Math.round(hours * 10) / 10,
      };
    });
  }, [teachers, summaryRecords]);

  if (!canManage) {
    return (
      <div>
        <ConfigBanner />
        <PageHeader
          title="Staff Attendance"
          sub="Clock in when you arrive at school, and clock out when you leave."
        />
        <StaffClockCard />
        {missing ? (
          <Card>
            <p className="text-sm text-slate-500">{STAFF_ATTENDANCE_MIGRATION_MSG}</p>
          </Card>
        ) : (
          <Card>
            <h2 className="mb-2 font-semibold">My recent days</h2>
            {myHistory.length === 0 ? (
              <p className="text-sm text-slate-500">No clock-ins yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-line text-xs text-slate-500">
                      <th className="py-2 pr-3">Date</th>
                      <th className="py-2 pr-3">In</th>
                      <th className="py-2 pr-3">Out</th>
                      <th className="py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {myHistory.map((r) => (
                      <tr key={r.id} className="border-b border-line">
                        <td className="py-2 pr-3">{r.attendance_date}</td>
                        <td className="py-2 pr-3">{lagosTimeLabel(r.clock_in_at)}</td>
                        <td className="py-2 pr-3">{lagosTimeLabel(r.clock_out_at)}</td>
                        <td className="py-2">{statusText(r)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        )}
      </div>
    );
  }

  return (
    <div>
      <ConfigBanner />
      <PageHeader
        title="Staff Attendance"
        sub="Staff clock in with their phone location at school. Set the resumption time and school location, then watch the board."
      />
      <Toast message={toast?.text ?? null} kind={toast?.kind ?? "success"} onDismiss={() => setToast(null)} />
      <StaffClockCard />
      {missing ? (
        <Card>
          <p className="text-sm text-slate-500">{STAFF_ATTENDANCE_MIGRATION_MSG}</p>
        </Card>
      ) : (
        <>
          {settingsLoaded && schoolId && profile && (
            <SettingsForm
              schoolId={schoolId}
              profileId={profile.id}
              initial={settings}
              busy={busy}
              setBusy={(b) => {
                busyRef.current = b;
                setBusy(b);
              }}
              isBusy={() => busyRef.current}
              onSaved={(s) => {
                setSettings(s);
                showToast("Staff attendance settings saved.");
              }}
              onError={(m) => showToast(m, "error")}
            />
          )}
          <BoardSection
            date={date}
            setDate={setDate}
            board={board}
            settings={settings}
            profileName={profileName}
            onExport={() =>
              downloadCsv(
                `staff-attendance-${date}.csv`,
                ["date", "staff", "status", "clock_in", "clock_out", "late_minutes", "method", "distance_m", "adjusted", "note"],
                board.map((row) => ({
                  date,
                  staff: row.name,
                  status: row.statusLabel,
                  clock_in: row.record?.clock_in_at ? lagosTimeLabel(row.record.clock_in_at) : "",
                  clock_out: row.record?.clock_out_at ? lagosTimeLabel(row.record.clock_out_at) : "",
                  late_minutes: row.record?.late_minutes ?? "",
                  method: row.record?.method ?? "",
                  distance_m: row.record?.clock_in_distance_m ?? "",
                  adjusted: row.record?.admin_adjusted_by ? "yes" : "",
                  note: row.record?.note ?? "",
                })),
              )
            }
            adjust={
              schoolId && profile ? (
                <AdjustPanel
                  schoolId={schoolId}
                  profileId={profile.id}
                  date={date}
                  board={board}
                  profiles={profiles}
                  settings={settings}
                  onDone={async (msg) => {
                    showToast(msg);
                    await Promise.all([loadRecords(), loadSummary()]);
                  }}
                  onError={(m) => showToast(m, "error")}
                />
              ) : null
            }
          />
          <Card>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">
                Summary - {summaryRange === "week" ? "week" : "month"} of {dayLabel(date)}
              </h2>
              <div className="flex gap-2">
                {(["week", "month"] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setSummaryRange(r)}
                    className={`rounded-full px-3 py-1.5 text-sm font-semibold ${
                      summaryRange === r
                        ? "bg-royal text-white"
                        : "border border-line bg-white text-slate-600"
                    }`}
                  >
                    {r === "week" ? "Weekly" : "Monthly"}
                  </button>
                ))}
                <button
                  type="button"
                  className="rounded-lg border border-line px-3 py-1.5 text-sm font-semibold"
                  onClick={() =>
                    downloadCsv(
                      `staff-attendance-summary-${summaryBounds.from}-to-${summaryBounds.to}.csv`,
                      ["staff", "days_present", "late_count", "leave_days", "avg_resumption", "total_hours"],
                      summary.map((s) => ({
                        staff: s.name,
                        days_present: s.present,
                        late_count: s.late,
                        leave_days: s.leave,
                        avg_resumption: s.avgIn,
                        total_hours: s.hours,
                      })),
                    )
                  }
                >
                  Download CSV
                </button>
              </div>
            </div>
            <p className="mb-2 text-xs text-slate-500">
              {summaryBounds.from} to {summaryBounds.to}. Total hours counts days with
              both clock-in and clock-out.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-line text-xs text-slate-500">
                    <th className="py-2 pr-3">Staff</th>
                    <th className="py-2 pr-3">Present</th>
                    <th className="py-2 pr-3">Late</th>
                    <th className="py-2 pr-3">On leave</th>
                    <th className="py-2 pr-3">Avg resumption</th>
                    <th className="py-2">Total hours</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.map((s) => (
                    <tr key={s.teacherId} className="border-b border-line">
                      <td className="py-2 pr-3 font-medium">{s.name}</td>
                      <td className="py-2 pr-3">{s.present}</td>
                      <td className="py-2 pr-3">{s.late}</td>
                      <td className="py-2 pr-3">{s.leave}</td>
                      <td className="py-2 pr-3">{s.avgIn}</td>
                      <td className="py-2">{s.hours}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

function statusText(r: StaffAttendanceRecord): string {
  if (r.status === "on_leave") return "On leave";
  if (r.status === "absent") return "Absent";
  if (r.status === "late") return `Late by ${r.late_minutes} min`;
  return "On time";
}

function statusBadge(label: string): string {
  switch (label) {
    case "On time":
      return "dsv-msg-success";
    case "Late":
      return "border border-amber-300 bg-amber-50 text-amber-800";
    case "Absent":
      return "dsv-msg-error";
    case "On leave":
      return "border border-line bg-mist text-slate-600";
    default:
      return "border border-line bg-white text-slate-500";
  }
}

function BoardSection({
  date,
  setDate,
  board,
  settings,
  profileName,
  onExport,
  adjust,
}: {
  date: string;
  setDate: (d: string) => void;
  board: BoardRow[];
  settings: StaffAttendanceSettings | null;
  profileName: (id: string | null) => string;
  onExport: () => void;
  adjust: React.ReactNode;
}) {
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const row of board) c[row.statusLabel] = (c[row.statusLabel] ?? 0) + 1;
    return c;
  }, [board]);
  return (
    <div className="mb-4">
      <Card>
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="font-semibold">Board - {dayLabel(date)}</h2>
            <p className="mt-1 text-xs text-slate-500">
              {settings
                ? `Resumption ${settings.resumption_time.slice(0, 5)} (grace ${settings.grace_minutes} min)${
                    settings.absent_flag_time
                      ? `, absent flag ${settings.absent_flag_time.slice(0, 5)}`
                      : ""
                  }. `
                : "Settings not saved yet - save them above first. "}
              {Object.entries(counts)
                .map(([k, v]) => `${k}: ${v}`)
                .join(" - ")}
            </p>
          </div>
          <div className="flex items-end gap-2">
            <div>
              <label className={labelCls} htmlFor="sa-date">Date</label>
              <input
                id="sa-date"
                type="date"
                className={inputCls}
                value={date}
                onChange={(e) => setDate(e.target.value || lagosToday())}
              />
            </div>
            <button
              type="button"
              className="rounded-lg border border-line px-3 py-2 text-sm font-semibold"
              onClick={onExport}
            >
              Download CSV
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-line text-xs text-slate-500">
                <th className="py-2 pr-3">Staff</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Clock in</th>
                <th className="py-2 pr-3">Clock out</th>
                <th className="py-2 pr-3">Method</th>
                <th className="py-2">Distance</th>
              </tr>
            </thead>
            <tbody>
              {board.map((row) => (
                <tr key={row.key} className="border-b border-line">
                  <td className="py-2 pr-3 font-medium">
                    {row.name}
                    {row.record?.admin_adjusted_by && (
                      <span className="block text-xs font-normal text-slate-500">
                        Adjusted by {profileName(row.record.admin_adjusted_by) || "admin"}
                        {row.record.admin_adjusted_reason
                          ? ` - ${row.record.admin_adjusted_reason}`
                          : ""}
                      </span>
                    )}
                    {row.record?.note && (
                      <span className="block text-xs font-normal text-slate-500">
                        {row.record.note}
                      </span>
                    )}
                  </td>
                  <td className="py-2 pr-3">
                    <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${statusBadge(row.statusLabel)}`}>
                      {row.statusLabel}
                      {row.record?.status === "late" ? ` (${row.record.late_minutes} min)` : ""}
                    </span>
                  </td>
                  <td className="py-2 pr-3">{lagosTimeLabel(row.record?.clock_in_at ?? null)}</td>
                  <td className="py-2 pr-3">{lagosTimeLabel(row.record?.clock_out_at ?? null)}</td>
                  <td className="py-2 pr-3">
                    {row.record
                      ? row.record.method === "location"
                        ? "Location"
                        : row.record.method === "qr"
                          ? "QR"
                          : "Manual"
                      : "-"}
                  </td>
                  <td className="py-2">
                    {row.record?.clock_in_distance_m !== null &&
                    row.record?.clock_in_distance_m !== undefined
                      ? `${row.record.clock_in_distance_m} m`
                      : "-"}
                    {row.record?.low_accuracy && (
                      <span className="block text-xs text-amber-700">weak GPS fix</span>
                    )}
                  </td>
                </tr>
              ))}
              {board.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-3 text-slate-500">
                    No staff on record yet - add them under Teachers &amp; Staff first.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {adjust}
      </Card>
    </div>
  );
}

function AdjustPanel({
  schoolId,
  profileId,
  date,
  board,
  profiles,
  settings,
  onDone,
  onError,
}: {
  schoolId: string;
  profileId: string;
  date: string;
  board: BoardRow[];
  profiles: ProfileLite[];
  settings: StaffAttendanceSettings | null;
  onDone: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [teacherId, setTeacherId] = useState("");
  const [kind, setKind] = useState<"present" | "leave" | "absent">("present");
  const [inTime, setInTime] = useState("");
  const [outTime, setOutTime] = useState("");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const staffOptions = board.filter((r) => r.teacherId);
  const selected = staffOptions.find((r) => r.teacherId === teacherId) ?? null;

  const pick = (id: string) => {
    setTeacherId(id);
    const row = staffOptions.find((r) => r.teacherId === id);
    const r = row?.record;
    setKind(r?.status === "on_leave" ? "leave" : r?.status === "absent" ? "absent" : "present");
    setInTime(r?.clock_in_at ? lagosTimeLabel(r.clock_in_at) : "");
    setOutTime(r?.clock_out_at ? lagosTimeLabel(r.clock_out_at) : "");
    setNote(r?.note ?? "");
    setReason("");
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (savingRef.current) return;
    if (!selected?.teacherId) {
      onError("Pick a staff member first.");
      return;
    }
    if (!reason.trim()) {
      onError("Write the reason for this change - it is kept on the record.");
      return;
    }
    if (kind === "present" && !inTime) {
      onError("Enter the clock-in time, or pick On leave / Absent.");
      return;
    }
    if (inTime && outTime && outTime <= inTime) {
      onError("Clock-out time must be after clock-in time.");
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const resumption = settings?.resumption_time.slice(0, 5) ?? "07:30";
      const grace = settings?.grace_minutes ?? 10;
      const inMins = timeToMinutes(inTime || null);
      const resMins = timeToMinutes(resumption) ?? 450;
      const isLate = kind === "present" && inMins !== null && inMins > resMins + grace;
      const row = {
        school_id: schoolId,
        teacher_id: selected.teacherId,
        profile_id:
          selected.record?.profile_id ??
          profiles.find((p) => p.teacher_id === selected.teacherId)?.id ??
          null,
        attendance_date: date,
        clock_in_at: kind === "present" ? `${date}T${inTime}:00+01:00` : null,
        clock_out_at:
          kind === "present" && outTime ? `${date}T${outTime}:00+01:00` : null,
        // Manual record: old GPS readings no longer apply.
        clock_in_latitude: null,
        clock_in_longitude: null,
        clock_in_distance_m: null,
        clock_in_accuracy_m: null,
        clock_out_latitude: null,
        clock_out_longitude: null,
        clock_out_distance_m: null,
        clock_out_accuracy_m: null,
        low_accuracy: false,
        method: "manual",
        status:
          kind === "leave" ? "on_leave" : kind === "absent" ? "absent" : isLate ? "late" : "on_time",
        late_minutes: isLate && inMins !== null ? Math.max(0, inMins - resMins) : 0,
        note: note.trim() || null,
        admin_adjusted_by: profileId,
        admin_adjusted_at: new Date().toISOString(),
        admin_adjusted_reason: reason.trim(),
      };
      const { error } = selected.record
        ? await supabase.from("staff_attendance").update(row).eq("id", selected.record.id)
        : await supabase.from("staff_attendance").insert(row);
      if (error) {
        onError(
          isStaffAttendanceMissing(error)
            ? STAFF_ATTENDANCE_MIGRATION_MSG
            : friendlyError(error, "Could not save that change. Please try again."),
        );
        return;
      }
      setOpen(false);
      await onDone(
        kind === "leave"
          ? `${selected.name} marked on leave for ${date}.`
          : kind === "absent"
            ? `${selected.name} marked absent for ${date}.`
            : `${selected.name} updated for ${date} (marked as adjusted).`,
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!selected?.record || savingRef.current) return;
    if (!window.confirm(`Remove ${selected.name}'s record for ${date}? They will show as not yet in / absent again.`))
      return;
    savingRef.current = true;
    setSaving(true);
    try {
      const { error } = await supabase
        .from("staff_attendance")
        .delete()
        .eq("id", selected.record.id);
      if (error) {
        onError(friendlyError(error, "Could not remove that record."));
        return;
      }
      setOpen(false);
      await onDone(`${selected.name}'s record for ${date} removed.`);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        className="mt-3 rounded-lg border border-line px-3 py-2 text-sm font-semibold"
        onClick={() => setOpen(true)}
      >
        Mark leave / adjust a record
      </button>
    );
  }
  return (
    <form onSubmit={save} className="mt-4 rounded-xl border border-line bg-mist p-3">
      <h3 className="mb-2 text-sm font-semibold">Mark leave / adjust - {dayLabel(date)}</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={labelCls} htmlFor="sa-adj-staff">Staff member</label>
          <select
            id="sa-adj-staff"
            className={inputCls}
            value={teacherId}
            onChange={(e) => pick(e.target.value)}
          >
            <option value="">- Choose staff -</option>
            {staffOptions.map((r) => (
              <option key={r.key} value={r.teacherId as string}>
                {r.name} ({r.statusLabel})
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelCls} htmlFor="sa-adj-kind">Mark as</label>
          <select
            id="sa-adj-kind"
            className={inputCls}
            value={kind}
            onChange={(e) => setKind(e.target.value as typeof kind)}
          >
            <option value="present">Present (set times)</option>
            <option value="leave">On leave</option>
            <option value="absent">Absent</option>
          </select>
        </div>
        {kind === "present" && (
          <>
            <div>
              <label className={labelCls} htmlFor="sa-adj-in">Clock-in time</label>
              <input id="sa-adj-in" type="time" className={inputCls} value={inTime} onChange={(e) => setInTime(e.target.value)} />
            </div>
            <div>
              <label className={labelCls} htmlFor="sa-adj-out">Clock-out time (optional)</label>
              <input id="sa-adj-out" type="time" className={inputCls} value={outTime} onChange={(e) => setOutTime(e.target.value)} />
            </div>
          </>
        )}
        <div>
          <label className={labelCls} htmlFor="sa-adj-reason">Reason (kept on the record)</label>
          <input
            id="sa-adj-reason"
            className={inputCls}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Phone battery died, verified at gate"
          />
        </div>
        <div>
          <label className={labelCls} htmlFor="sa-adj-note">Note (optional)</label>
          <input id="sa-adj-note" className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="submit" className={btnCls} disabled={saving}>
          {saving ? "Saving..." : "Save change"}
        </button>
        <button
          type="button"
          className="rounded-lg border border-line px-3 py-2 text-sm font-semibold"
          onClick={() => setOpen(false)}
          disabled={saving}
        >
          Cancel
        </button>
        {selected?.record && (
          <button
            type="button"
            className="rounded-lg border border-line px-3 py-2 text-sm font-semibold text-red-700"
            onClick={() => void remove()}
            disabled={saving}
          >
            Remove record
          </button>
        )}
      </div>
    </form>
  );
}

function SettingsForm({
  schoolId,
  profileId,
  initial,
  busy,
  setBusy,
  isBusy,
  onSaved,
  onError,
}: {
  schoolId: string;
  profileId: string;
  initial: StaffAttendanceSettings | null;
  busy: boolean;
  setBusy: (b: boolean) => void;
  isBusy: () => boolean;
  onSaved: (s: StaffAttendanceSettings) => void;
  onError: (msg: string) => void;
}) {
  const base = initial ?? { ...DEFAULT_SETTINGS, school_id: schoolId, morning_summary_sent_on: null, clockin_reminder_sent_on: null };
  const [enabled, setEnabled] = useState(base.enabled);
  const [resumption, setResumption] = useState(base.resumption_time.slice(0, 5));
  const [grace, setGrace] = useState(String(base.grace_minutes));
  const [closing, setClosing] = useState(base.closing_time?.slice(0, 5) ?? "");
  const [absentFlag, setAbsentFlag] = useState(base.absent_flag_time?.slice(0, 5) ?? "");
  const [lat, setLat] = useState(base.latitude !== null ? String(base.latitude) : "");
  const [lng, setLng] = useState(base.longitude !== null ? String(base.longitude) : "");
  const [radius, setRadius] = useState(String(base.radius_m));
  const [locationRequired, setLocationRequired] = useState(base.location_required);
  const [clockOutEnabled, setClockOutEnabled] = useState(base.clock_out_enabled);
  const [methods, setMethods] = useState<string[]>(base.allowed_methods);
  const [geoMsg, setGeoMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [locating, setLocating] = useState(false);

  const useMyLocation = async () => {
    setLocating(true);
    setGeoMsg(null);
    try {
      const fix = await getCurrentPosition();
      setLat(fix.lat.toFixed(6));
      setLng(fix.lng.toFixed(6));
      setGeoMsg({
        text: `Location read (accuracy about ${Math.round(fix.accuracy)} m). Check it, then save settings. Stand at the centre of the school compound for the best point.`,
        ok: true,
      });
    } catch (e) {
      setGeoMsg({ text: e instanceof Error ? e.message : "Location could not be read.", ok: false });
    } finally {
      setLocating(false);
    }
  };

  const testDistance = async () => {
    const la = Number(lat);
    const ln = Number(lng);
    if (!lat || !lng || !Number.isFinite(la) || !Number.isFinite(ln)) {
      setGeoMsg({ text: "Set the school latitude and longitude first, then test.", ok: false });
      return;
    }
    setLocating(true);
    setGeoMsg(null);
    try {
      const fix = await getCurrentPosition();
      const d = Math.round(distanceM(la, ln, fix.lat, fix.lng));
      const r = Number(radius) || 200;
      setGeoMsg({
        text: `You are about ${d} m from the saved school point (GPS accuracy about ${Math.round(fix.accuracy)} m). Radius is ${r} m, so clock-in from here would ${d - fix.accuracy <= r ? "be accepted" : "be refused"}.`,
        ok: d - fix.accuracy <= r,
      });
    } catch (e) {
      setGeoMsg({ text: e instanceof Error ? e.message : "Location could not be read.", ok: false });
    } finally {
      setLocating(false);
    }
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (isBusy()) return;
    const la = lat.trim() ? Number(lat) : null;
    const ln = lng.trim() ? Number(lng) : null;
    if ((la === null) !== (ln === null)) {
      onError("Enter both latitude and longitude, or leave both blank.");
      return;
    }
    if (la !== null && (la < -90 || la > 90)) {
      onError("Latitude must be between -90 and 90.");
      return;
    }
    if (ln !== null && (ln < -180 || ln > 180)) {
      onError("Longitude must be between -180 and 180.");
      return;
    }
    if (locationRequired && la === null) {
      onError("Location is required, so set the school location first - use the button while standing at school, or type the coordinates.");
      return;
    }
    const radiusM = Number(radius);
    if (!Number.isFinite(radiusM) || radiusM < 20 || radiusM > 5000) {
      onError("Radius must be between 20 and 5000 metres.");
      return;
    }
    const graceM = Number(grace);
    if (!Number.isFinite(graceM) || graceM < 0 || graceM > 240) {
      onError("Grace minutes must be between 0 and 240.");
      return;
    }
    if (!resumption) {
      onError("Set the resumption time.");
      return;
    }
    if (methods.length === 0) {
      onError("Allow at least one clock-in method.");
      return;
    }
    setBusy(true);
    try {
      const row = {
        school_id: schoolId,
        enabled,
        resumption_time: resumption,
        grace_minutes: Math.round(graceM),
        closing_time: closing || null,
        absent_flag_time: absentFlag || null,
        latitude: la,
        longitude: ln,
        radius_m: Math.round(radiusM),
        location_required: locationRequired,
        clock_out_enabled: clockOutEnabled,
        allowed_methods: methods,
        updated_by: profileId,
        updated_at: new Date().toISOString(),
      };
      const { data, error } = await supabase
        .from("staff_attendance_settings")
        .upsert(row, { onConflict: "school_id" })
        .select("*")
        .single();
      if (error) {
        onError(
          isStaffAttendanceMissing(error)
            ? STAFF_ATTENDANCE_MIGRATION_MSG
            : friendlyError(error, "Could not save settings. Please try again."),
        );
        return;
      }
      onSaved(data as StaffAttendanceSettings);
    } finally {
      setBusy(false);
    }
  };

  const toggleMethod = (m: string) =>
    setMethods((prev) => (prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m]));

  const radiusPresets = [100, 200, 300, 500];
  const locationSet = Boolean(lat && lng);

  return (
    <div className="mb-4">
      <Card>
        <h2 className="font-semibold">Set up staff attendance</h2>
        <p className="mb-3 mt-1 text-sm text-slate-500">
          {initial
            ? "Saved settings are live. Staff can clock in any time of day inside the school area - resumption time only decides On time or Late."
            : "Four quick steps, then staff can clock in any time of day inside the school area."}
        </p>
        <form onSubmit={save}>
          <ol className="space-y-4">
            <li>
              <p className="text-sm font-semibold">1. School location</p>
              <p className="mt-1 text-sm text-slate-500">
                {locationSet
                  ? `Location set (${lat}, ${lng}). Staff must be inside the area below to clock in.`
                  : "Stand at the centre of the school compound and tap the button."}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="rounded-lg border border-line px-3 py-2 text-sm font-semibold disabled:opacity-50"
                  onClick={() => void useMyLocation()}
                  disabled={locating}
                >
                  {locating ? "Reading location..." : locationSet ? "Update to my current location" : "Use my current location"}
                </button>
                {locationSet && (
                  <button
                    type="button"
                    className="rounded-lg border border-line px-3 py-2 text-sm font-semibold disabled:opacity-50"
                    onClick={() => void testDistance()}
                    disabled={locating}
                  >
                    Test my distance
                  </button>
                )}
              </div>
            </li>
            <li>
              <p className="text-sm font-semibold">2. Clock-in area (radius)</p>
              <p className="mt-1 text-sm text-slate-500">
                How far from the school point staff can clock in. Bigger compound, bigger radius.
                The platform owner can also set this from the Mother Board.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {radiusPresets.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRadius(String(r))}
                    className={`rounded-full px-4 py-2 text-sm font-semibold ${
                      Number(radius) === r
                        ? "bg-royal text-white"
                        : "border border-line bg-white text-slate-600"
                    }`}
                  >
                    {r} m
                  </button>
                ))}
                <label className="flex items-center gap-2 text-sm">
                  <span className="text-slate-500">Custom</span>
                  <input
                    id="sa-radius"
                    type="number"
                    min={20}
                    max={5000}
                    className={`${inputCls} w-28`}
                    value={radius}
                    onChange={(e) => setRadius(e.target.value)}
                    aria-label="Custom radius in metres"
                  />
                  <span className="text-slate-500">metres</span>
                </label>
              </div>
            </li>
            <li>
              <p className="text-sm font-semibold">3. Resumption time</p>
              <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:max-w-md">
                <div>
                  <label className={labelCls} htmlFor="sa-resumption">Resumption time</label>
                  <input id="sa-resumption" type="time" className={inputCls} value={resumption} onChange={(e) => setResumption(e.target.value)} />
                </div>
                <div>
                  <label className={labelCls} htmlFor="sa-grace">Grace minutes</label>
                  <input id="sa-grace" type="number" min={0} max={240} className={inputCls} value={grace} onChange={(e) => setGrace(e.target.value)} />
                </div>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Only decides the On time / Late label. Staff can still clock in later in the day.
              </p>
            </li>
            <li>
              <p className="text-sm font-semibold">4. Clock-out</p>
              <label className="mt-2 flex items-center gap-2 text-sm">
                <input type="checkbox" checked={clockOutEnabled} onChange={(e) => setClockOutEnabled(e.target.checked)} />
                Staff also clock out when leaving
              </label>
              <p className="mt-1 text-xs text-slate-500">
                Off by default - the clock-in date and time alone complete the record.
                Turn it on only if you want leaving times too.
              </p>
            </li>
          </ol>

          <details className="mt-4 rounded-xl border border-line p-3">
            <summary className="cursor-pointer text-sm font-semibold">More options</summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className={labelCls} htmlFor="sa-closing">Closing time (optional)</label>
                <input id="sa-closing" type="time" className={inputCls} value={closing} onChange={(e) => setClosing(e.target.value)} />
              </div>
              <div>
                <label className={labelCls} htmlFor="sa-flag">Absent flag time (optional)</label>
                <input id="sa-flag" type="time" className={inputCls} value={absentFlag} onChange={(e) => setAbsentFlag(e.target.value)} />
                <p className="mt-1 text-xs text-slate-500">
                  After this time, staff not in show as Absent and admins get the morning summary.
                  The avatar clock-in prompt also stops then.
                </p>
              </div>
              <div>
                <label className={labelCls} htmlFor="sa-lat">School latitude</label>
                <input id="sa-lat" inputMode="decimal" className={inputCls} value={lat} onChange={(e) => setLat(e.target.value)} placeholder="e.g. 6.524379" />
              </div>
              <div>
                <label className={labelCls} htmlFor="sa-lng">School longitude</label>
                <input id="sa-lng" inputMode="decimal" className={inputCls} value={lng} onChange={(e) => setLng(e.target.value)} placeholder="e.g. 3.379206" />
              </div>
              <div className="flex flex-col justify-end gap-2 text-sm">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
                  Staff attendance on
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={locationRequired} onChange={(e) => setLocationRequired(e.target.checked)} />
                  Location required to clock in
                </label>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-4 text-sm">
              <span className="font-semibold text-slate-600">Allowed methods:</span>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={methods.includes("location")} onChange={() => toggleMethod("location")} />
                Phone location
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={methods.includes("manual")} onChange={() => toggleMethod("manual")} />
                Manual (admin marks in)
              </label>
              <label className="flex items-center gap-2 text-slate-400">
                <input type="checkbox" disabled checked={methods.includes("qr")} />
                QR code (coming later)
              </label>
            </div>
          </details>

          {geoMsg && (
            <p className={`${geoMsg.ok ? msgSuccessCls : msgErrorCls} mt-3`}>{geoMsg.text}</p>
          )}
          <div className="mt-4">
            <button type="submit" className={btnCls} disabled={busy}>
              {busy ? "Saving..." : "Save settings"}
            </button>
          </div>
        </form>
      </Card>
    </div>
  );
}
