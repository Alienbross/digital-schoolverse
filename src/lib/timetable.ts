// Timetable builder helpers (migration 0055).
// Periods are defined once per school; lessons live in timetable_slots.
// Everything fails gracefully before 0055 runs: reads return empty,
// writes return a plain error the UI can show.

import { supabase } from "@/lib/supabase";
import { notifyWithPush } from "@/lib/push";

export const SLOT_TYPES = ["Lesson", "Break", "Assembly", "Games", "Free"] as const;
export type SlotType = (typeof SLOT_TYPES)[number];

export const DAY_NAMES = [
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
];

export type TimetablePeriod = {
  id: string;
  school_id: string;
  period: number;
  name: string;
  start_time: string | null;
  end_time: string | null;
  kind: SlotType;
};

export type TimetableSlot = {
  id: string;
  school_id: string;
  class_id: string;
  day_of_week: number;
  period: number;
  subject_id: string | null;
  teacher_id: string | null;
  start_time: string | null;
  end_time: string | null;
  room: string | null;
  slot_type: SlotType;
  label: string | null;
};

export const MIGRATION_MSG =
  "Timetable setup is not switched on yet. Ask the platform owner to run the latest database update (0055), then try again.";

export function isMissingTable(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  const m = (error.message ?? "").toLowerCase();
  return (
    error.code === "42P01" ||
    m.includes("does not exist") ||
    m.includes("could not find the table") ||
    m.includes("slot_type") ||
    m.includes("label")
  );
}

export async function fetchPeriods(schoolId: string): Promise<TimetablePeriod[]> {
  const { data, error } = await supabase
    .from("timetable_periods")
    .select("*")
    .eq("school_id", schoolId)
    .order("period");
  if (error) return [];
  return (data as TimetablePeriod[] | null) ?? [];
}

export async function fetchSaturday(schoolId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("timetable_settings")
    .select("saturday")
    .eq("school_id", schoolId)
    .maybeSingle();
  if (error || !data) return false;
  return Boolean((data as { saturday: boolean }).saturday);
}

export async function fetchSlots(schoolId: string): Promise<TimetableSlot[]> {
  const { data, error } = await supabase
    .from("timetable_slots")
    .select("*")
    .eq("school_id", schoolId)
    .order("day_of_week")
    .order("period");
  if (error) return [];
  return ((data as Record<string, unknown>[] | null) ?? []).map((r) => ({
    ...(r as unknown as TimetableSlot),
    slot_type: ((r.slot_type as SlotType) ?? "Lesson") as SlotType,
    label: (r.label as string | null) ?? null,
  }));
}

export type Clash = { kind: "teacher" | "class" | "room"; slot: TimetableSlot };

/** Client-side clash check with a clear message; DB indexes back it up. */
export function findClash(
  slots: TimetableSlot[],
  candidate: {
    id?: string | null;
    class_id: string;
    day_of_week: number;
    period: number;
    teacher_id: string | null;
    room: string | null;
  },
): Clash | null {
  for (const s of slots) {
    if (candidate.id && s.id === candidate.id) continue;
    if (s.day_of_week !== candidate.day_of_week || s.period !== candidate.period) continue;
    if (s.class_id === candidate.class_id) return { kind: "class", slot: s };
    if (candidate.teacher_id && s.teacher_id === candidate.teacher_id)
      return { kind: "teacher", slot: s };
    if (
      candidate.room &&
      s.room &&
      s.room.trim().toLowerCase() === candidate.room.trim().toLowerCase()
    )
      return { kind: "room", slot: s };
  }
  return null;
}

/** teacher record id -> profile id (for notifications). */
export async function profileIdsForTeachers(
  schoolId: string,
  teacherIds: string[],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const ids = [...new Set(teacherIds.filter(Boolean))];
  if (ids.length === 0) return out;
  const { data } = await supabase
    .from("profiles")
    .select("id, teacher_id")
    .eq("school_id", schoolId)
    .in("teacher_id", ids);
  for (const r of (data as { id: string; teacher_id: string }[] | null) ?? [])
    out[r.teacher_id] = r.id;
  return out;
}

async function audienceIds(
  schoolId: string,
  audience: string,
  classIds: string[],
): Promise<string[]> {
  const { data, error } = await supabase.rpc("audience_profile_ids", {
    p_school_id: schoolId,
    p_audience: audience,
    p_class_ids: classIds,
  });
  if (error || !Array.isArray(data)) return [];
  return data as string[];
}

/**
 * Notify affected teacher + class students/parents about a timetable
 * change. One summary message per audience; never blocks the save.
 */
export async function notifyTimetableChange(args: {
  schoolId: string;
  classId: string;
  className: string;
  teacherId: string | null;
  actorProfileId: string | null;
  title: string;
  body: string;
}): Promise<void> {
  try {
    const jobs: Promise<unknown>[] = [];
    if (args.teacherId) {
      const map = await profileIdsForTeachers(args.schoolId, [args.teacherId]);
      const pid = map[args.teacherId];
      if (pid && pid !== args.actorProfileId)
        jobs.push(
          notifyWithPush({
            schoolId: args.schoolId,
            recipientIds: [pid],
            kind: "timetable",
            title: args.title,
            body: args.body,
            link: "/teacher?tab=timetable",
          }),
        );
    }
    const [students, parents] = await Promise.all([
      audienceIds(args.schoolId, "students_of_class", [args.classId]),
      audienceIds(args.schoolId, "parents_of_classes", [args.classId]),
    ]);
    const stu = students.filter((id) => id !== args.actorProfileId);
    const par = parents.filter((id) => id !== args.actorProfileId);
    if (stu.length)
      jobs.push(
        notifyWithPush({
          schoolId: args.schoolId,
          recipientIds: stu,
          kind: "timetable",
          title: args.title,
          body: args.body,
          link: "/student",
        }),
      );
    if (par.length)
      jobs.push(
        notifyWithPush({
          schoolId: args.schoolId,
          recipientIds: par,
          kind: "timetable",
          title: args.title,
          body: args.body,
          link: "/parent",
        }),
      );
    await Promise.allSettled(jobs);
  } catch {
    // Notification failure never fails the timetable save.
  }
}

export function fmtTime(t: string | null): string {
  if (!t) return "";
  return t.slice(0, 5);
}
