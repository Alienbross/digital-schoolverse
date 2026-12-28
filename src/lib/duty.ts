// Duty roster helpers (migration 0055).
// Notifications: assignment / change / removal go out at once (bell +
// phone push). Reminders (evening before, 1 hour before) have no cron
// in this project, so they are on-load: whoever opens the portal first
// in the window claims the stamp on the staff row and sends. If nobody
// opens the portal in the window, that reminder does not send - the
// assignment notification already landed, so staff are never uninformed.

import { supabase } from "@/lib/supabase";
import { notifyWithPush } from "@/lib/push";
import { profileIdsForTeachers, isMissingTable, MIGRATION_MSG } from "@/lib/timetable";

export { isMissingTable, MIGRATION_MSG };

export const SEED_DUTY_TYPES = [
  "Morning gate duty",
  "Break supervision",
  "Assembly duty",
  "Closing duty",
  "Sickbay duty",
  "Exam invigilation",
  "Bus duty",
];

export type DutyType = {
  id: string;
  school_id: string;
  name: string;
  default_start: string | null;
  default_end: string | null;
};

export type DutyAssignment = {
  id: string;
  school_id: string;
  duty_type_id: string;
  duty_date: string;
  start_time: string | null;
  end_time: string | null;
  location: string | null;
  note: string | null;
  repeat_group: string | null;
  created_by: string | null;
};

export type DutyStaff = {
  id: string;
  assignment_id: string;
  school_id: string;
  teacher_id: string;
  profile_id: string | null;
  acked_at: string | null;
  reminded_evening_at: string | null;
  reminded_hour_at: string | null;
};

export type DutySwap = {
  id: string;
  school_id: string;
  assignment_id: string;
  requester_teacher_id: string;
  target_teacher_id: string | null;
  reason: string | null;
  status: "Pending" | "Approved" | "Declined";
  created_at: string;
};

export function dutyWhen(a: DutyAssignment): string {
  const d = new Date(`${a.duty_date}T00:00:00`);
  const day = d.toLocaleDateString("en-GB", {
    weekday: "short", day: "numeric", month: "short",
  });
  const t = a.start_time
    ? `, ${a.start_time.slice(0, 5)}${a.end_time ? `-${a.end_time.slice(0, 5)}` : ""}`
    : "";
  return `${day}${t}`;
}

/** Bell + push to assigned teachers (by teacher record id). */
export async function notifyDutyTeachers(args: {
  schoolId: string;
  teacherIds: string[];
  actorProfileId: string | null;
  title: string;
  body: string;
  link?: string;
}): Promise<void> {
  try {
    const map = await profileIdsForTeachers(args.schoolId, args.teacherIds);
    const ids = [...new Set(Object.values(map))].filter(
      (id) => id !== args.actorProfileId,
    );
    if (ids.length === 0) return;
    await notifyWithPush({
      schoolId: args.schoolId,
      recipientIds: ids,
      kind: "duty",
      title: args.title,
      body: args.body,
      link: args.link ?? "/teacher?tab=duties",
    });
  } catch {
    // Never fail the roster save because a notification failed.
  }
}

function lagosNow(): Date {
  // Portal users are in Africa/Lagos (UTC+1, no DST).
  return new Date(Date.now() + 60 * 60 * 1000);
}

/**
 * On-load duty reminders. Evening-before: from 17:00 Lagos the day
 * before until duty start. One-hour: from 70 minutes before start
 * until start. Claim-then-send via stamp update so two open portals
 * do not double-send.
 */
export async function ensureDutyReminders(schoolId: string): Promise<void> {
  try {
    const now = lagosNow();
    const today = now.toISOString().slice(0, 10);
    const tomorrow = new Date(now.getTime() + 24 * 3600 * 1000)
      .toISOString()
      .slice(0, 10);
    const { data: assignments, error } = await supabase
      .from("duty_assignments")
      .select("*")
      .eq("school_id", schoolId)
      .in("duty_date", [today, tomorrow]);
    if (error || !assignments?.length) return;
    const list = assignments as DutyAssignment[];
    const { data: types } = await supabase
      .from("duty_types")
      .select("id, name")
      .eq("school_id", schoolId);
    const typeName: Record<string, string> = {};
    for (const t of (types as { id: string; name: string }[] | null) ?? [])
      typeName[t.id] = t.name;
    const { data: staff } = await supabase
      .from("duty_assignment_staff")
      .select("*")
      .eq("school_id", schoolId)
      .in("assignment_id", list.map((a) => a.id));
    const rows = (staff as DutyStaff[] | null) ?? [];

    for (const a of list) {
      const start = new Date(
        `${a.duty_date}T${(a.start_time ?? "08:00:00").slice(0, 8)}Z`,
      );
      const minsToStart = (start.getTime() - now.getTime()) / 60000;
      const eveningWindow =
        a.duty_date === tomorrow && now.getUTCHours() >= 17;
      const hourWindow = minsToStart <= 70 && minsToStart > 0;
      if (!eveningWindow && !hourWindow) continue;
      const column = hourWindow ? "reminded_hour_at" : "reminded_evening_at";
      for (const row of rows.filter((r) => r.assignment_id === a.id)) {
        if (row[column]) continue;
        const { data: claimed } = await supabase
          .from("duty_assignment_staff")
          .update({ [column]: new Date().toISOString() })
          .eq("id", row.id)
          .is(column, null)
          .select("id");
        if (!claimed?.length) continue;
        await notifyDutyTeachers({
          schoolId,
          teacherIds: [row.teacher_id],
          actorProfileId: null,
          title: hourWindow
            ? `Duty in about 1 hour: ${typeName[a.duty_type_id] ?? "Duty"}`
            : `Duty tomorrow: ${typeName[a.duty_type_id] ?? "Duty"}`,
          body: `${typeName[a.duty_type_id] ?? "Duty"} - ${dutyWhen(a)}${a.location ? ` at ${a.location}` : ""}.`,
        });
      }
    }
  } catch {
    // Reminders are best-effort on load.
  }
}
