"use client";

import { useEffect, useMemo, useState } from "react";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { useAuth, useCanManage } from "@/lib/auth";
import { friendlyError } from "@/lib/friendly-error";
import {
  btnCls,
  Card,
  ConfigBanner,
  inputCls,
  labelCls,
  PageHeader,
  SearchSelect,
  Toast,
} from "@/components/ui";
import {
  DAY_NAMES,
  MIGRATION_MSG,
  SLOT_TYPES,
  fetchPeriods,
  fetchSaturday,
  fetchSlots,
  findClash,
  fmtTime,
  isMissingTable,
  notifyTimetableChange,
  type SlotType,
  type TimetablePeriod,
  type TimetableSlot,
} from "@/lib/timetable";

type ClassOpt = { id: string; name: string };
type SubjectOpt = { id: string; name: string };
type TeacherOpt = { id: string; first_name: string; last_name: string };

type SlotRow = {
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

type PeriodForm = {
  id: string | null;
  period: number;
  name: string;
  start: string;
  end: string;
  kind: SlotType;
};

type CellEditor = {
  day: number;
  period: number;
  existingId: string | null;
  subjectId: string;
  teacherId: string;
  room: string;
  slotType: SlotType;
  label: string;
};

const secondaryBtnCls =
  "rounded-lg border border-line bg-white px-3 py-2 text-sm font-semibold text-ink hover:bg-mist disabled:opacity-50";
const dangerBtnCls =
  "rounded-lg border border-red-200 bg-white px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50";

/** True when the error is about the slot_type / label columns that
 *  migration 0055 adds, so the write can be retried without them. */
function mentionsExtendedColumns(error: { message?: string } | null): boolean {
  const m = (error?.message ?? "").toLowerCase();
  return m.includes("slot_type") || m.includes("label");
}

function stripExtendedColumns(row: SlotRow) {
  return {
    school_id: row.school_id,
    class_id: row.class_id,
    day_of_week: row.day_of_week,
    period: row.period,
    subject_id: row.subject_id,
    teacher_id: row.teacher_id,
    start_time: row.start_time,
    end_time: row.end_time,
    room: row.room,
  };
}

function addMinutes(time: string, minutes: number): string {
  const [h, m] = time.split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return time;
  const total = h * 60 + m + minutes;
  const hh = Math.floor(total / 60) % 24;
  const mm = total % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

/** Period 1-8 from 08:00, 40 minutes each, with a 30 minute break
 *  after Period 3. The break takes its own period number. */
function standardPeriods(schoolId: string) {
  const rows: {
    school_id: string;
    period: number;
    name: string;
    start_time: string;
    end_time: string;
    kind: SlotType;
  }[] = [];
  let period = 0;
  let start = "08:00";
  for (let n = 1; n <= 8; n += 1) {
    period += 1;
    const end = addMinutes(start, 40);
    rows.push({
      school_id: schoolId,
      period,
      name: `Period ${n}`,
      start_time: start,
      end_time: end,
      kind: "Lesson",
    });
    start = end;
    if (n === 3) {
      period += 1;
      const breakEnd = addMinutes(start, 30);
      rows.push({
        school_id: schoolId,
        period,
        name: "Break",
        start_time: start,
        end_time: breakEnd,
        kind: "Break",
      });
      start = breakEnd;
    }
  }
  return rows;
}

export default function TimetableBuilderContent() {
  const { schoolId, profile, loading: authLoading } = useAuth();
  const canManage = useCanManage();
  const readOnly = !!profile && !canManage;

  const [loaded, setLoaded] = useState(false);
  const [schoolName, setSchoolName] = useState("");
  const [periods, setPeriods] = useState<TimetablePeriod[]>([]);
  const [saturday, setSaturday] = useState(false);
  const [slots, setSlots] = useState<TimetableSlot[]>([]);
  const [classes, setClasses] = useState<ClassOpt[]>([]);
  const [subjects, setSubjects] = useState<SubjectOpt[]>([]);
  const [teachers, setTeachers] = useState<TeacherOpt[]>([]);

  const [view, setView] = useState<"class" | "teacher">("class");
  const [classId, setClassId] = useState("");
  const [teacherViewId, setTeacherViewId] = useState("");
  const [editor, setEditor] = useState<CellEditor | null>(null);
  const [periodForm, setPeriodForm] = useState<PeriodForm | null>(null);

  const [copyToClassId, setCopyToClassId] = useState("");
  const [copyFromDay, setCopyFromDay] = useState("1");
  const [copyToDay, setCopyToDay] = useState("2");

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const busy = busyKey !== null;
  const [toast, setToast] = useState<{ message: string; kind: "success" | "error" } | null>(null);

  const showToast = (message: string, kind: "success" | "error" = "success") =>
    setToast({ message, kind });

  /** Before migration 0055 the periods fetch comes back empty and
   *  writes to the new tables fail - say so plainly instead of
   *  showing a raw database error. */
  const reportWriteError = (
    error: { message?: string; code?: string },
    fallback: string,
  ) => {
    if (periods.length === 0 && isMissingTable(error)) {
      showToast(MIGRATION_MSG, "error");
    } else {
      showToast(friendlyError(error, { fallback }), "error");
    }
  };

  const load = async () => {
    if (!schoolId) {
      setLoaded(true);
      return;
    }
    const [periodRows, saturdayOn, slotRows, classRes, subjectRes, teacherRes, schoolRes] =
      await Promise.all([
        fetchPeriods(schoolId),
        fetchSaturday(schoolId),
        fetchSlots(schoolId),
        supabase.from("classes").select("id, name").eq("school_id", schoolId).order("name"),
        supabase.from("subjects").select("id, name").eq("school_id", schoolId).order("name"),
        supabase
          .from("teachers")
          .select("id, first_name, last_name")
          .eq("school_id", schoolId)
          .order("last_name"),
        supabase.from("schools").select("name").eq("id", schoolId).maybeSingle(),
      ]);
    setPeriods(periodRows);
    setSaturday(saturdayOn);
    setSlots(slotRows);
    const classRows = (classRes.data as ClassOpt[] | null) ?? [];
    setClasses(classRows);
    setSubjects((subjectRes.data as SubjectOpt[] | null) ?? []);
    setTeachers((teacherRes.data as TeacherOpt[] | null) ?? []);
    setSchoolName((schoolRes.data as { name: string } | null)?.name ?? "");
    if (classRows.length > 0) setClassId((prev) => prev || classRows[0].id);
    setLoaded(true);
  };

  useEffect(() => {
    if (isSupabaseConfigured && !authLoading) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, schoolId]);

  const refreshSlots = async () => {
    if (schoolId) setSlots(await fetchSlots(schoolId));
  };
  const refreshPeriods = async () => {
    if (schoolId) setPeriods(await fetchPeriods(schoolId));
  };

  const days = useMemo(
    () => (saturday ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5]),
    [saturday],
  );

  // Before periods are set up (or before migration 0055 runs), fall
  // back to plain numbered periods so basic slot editing still works.
  const effectivePeriods: TimetablePeriod[] = useMemo(() => {
    if (periods.length > 0) return periods;
    const maxSlotPeriod = slots.reduce((max, s) => Math.max(max, s.period), 0);
    const count = Math.max(8, maxSlotPeriod);
    return Array.from({ length: count }, (_, i) => ({
      id: `fallback-${i + 1}`,
      school_id: schoolId ?? "",
      period: i + 1,
      name: `Period ${i + 1}`,
      start_time: null,
      end_time: null,
      kind: "Lesson" as SlotType,
    }));
  }, [periods, slots, schoolId]);

  const classNameOf = (id: string | null) =>
    classes.find((c) => c.id === id)?.name ?? "another class";
  const subjectNameOf = (id: string | null) =>
    subjects.find((s) => s.id === id)?.name ?? "";
  const teacherNameOf = (id: string | null) => {
    const t = teachers.find((x) => x.id === id);
    return t ? `${t.first_name} ${t.last_name}` : "";
  };
  const periodNameOf = (period: number) =>
    effectivePeriods.find((p) => p.period === period)?.name || `Period ${period}`;
  const slotTitleOf = (slot: TimetableSlot) =>
    slot.slot_type === "Lesson"
      ? subjectNameOf(slot.subject_id) || "Lesson"
      : slot.label || slot.slot_type;

  const notify = (args: {
    classId: string;
    teacherId: string | null;
    body: string;
  }) => {
    if (!schoolId) return;
    void notifyTimetableChange({
      schoolId,
      classId: args.classId,
      className: classNameOf(args.classId),
      teacherId: args.teacherId,
      actorProfileId: profile?.id ?? null,
      title: "Timetable updated",
      body: args.body,
    });
  };

  // ---------------------------------------------------------- periods

  const openAddPeriod = () => {
    const next = periods.reduce((max, p) => Math.max(max, p.period), 0) + 1;
    const last = periods[periods.length - 1];
    const start = last?.end_time ? fmtTime(last.end_time) : "08:00";
    setPeriodForm({
      id: null,
      period: next,
      name: `Period ${next}`,
      start,
      end: addMinutes(start, 40),
      kind: "Lesson",
    });
  };

  const savePeriod = async () => {
    if (!schoolId || !periodForm || busy) return;
    if ((periodForm.start && !periodForm.end) || (!periodForm.start && periodForm.end)) {
      showToast("Give both a start and an end time, or leave both blank.", "error");
      return;
    }
    if (periodForm.start && periodForm.end && periodForm.end <= periodForm.start) {
      showToast("The end time must be after the start time.", "error");
      return;
    }
    const row = {
      school_id: schoolId,
      period: periodForm.period,
      name: periodForm.name.trim() || `Period ${periodForm.period}`,
      start_time: periodForm.start || null,
      end_time: periodForm.end || null,
      kind: periodForm.kind,
    };
    setBusyKey("period");
    const { error } = periodForm.id
      ? await supabase.from("timetable_periods").update(row).eq("id", periodForm.id)
      : await supabase.from("timetable_periods").insert(row);
    setBusyKey(null);
    if (error) {
      if (periods.length === 0 && isMissingTable(error)) {
        showToast(MIGRATION_MSG, "error");
      } else {
        showToast(
          friendlyError(error, {
            duplicate: `Period ${periodForm.period} already exists. Refresh and try again.`,
            fallback: "Could not save the period. Please try again.",
          }),
          "error",
        );
      }
      return;
    }
    setPeriodForm(null);
    await refreshPeriods();
    showToast(periodForm.id ? "Period updated." : "Period added.");
  };

  const deletePeriod = async (period: TimetablePeriod) => {
    if (busy) return;
    if (
      !window.confirm(
        `Delete ${period.name || `Period ${period.period}`}? Lessons saved in this period stay in the database but will not show in the grid until a period with number ${period.period} exists again.`,
      )
    )
      return;
    setBusyKey("period");
    const { error } = await supabase
      .from("timetable_periods")
      .delete()
      .eq("id", period.id);
    setBusyKey(null);
    if (error) {
      reportWriteError(error, "Could not delete the period. Please try again.");
      return;
    }
    if (periodForm?.id === period.id) setPeriodForm(null);
    await refreshPeriods();
    showToast("Period deleted.");
  };

  const seedPeriods = async () => {
    if (!schoolId || busy || periods.length > 0) return;
    if (
      !window.confirm(
        "Set up standard periods? Period 1-8 from 08:00, 40 minutes each, with a 30 minute break after Period 3. You can edit them afterwards.",
      )
    )
      return;
    setBusyKey("seed");
    const { error } = await supabase
      .from("timetable_periods")
      .insert(standardPeriods(schoolId));
    setBusyKey(null);
    if (error) {
      reportWriteError(error, "Could not set up the periods. Please try again.");
      return;
    }
    await refreshPeriods();
    showToast("Standard periods set up. Edit any period below if your times differ.");
  };

  // ---------------------------------------------------------- saturday

  const toggleSaturday = async (next: boolean) => {
    if (!schoolId || busy || readOnly) return;
    if (!next && slots.some((s) => s.day_of_week === 6)) {
      if (
        !window.confirm(
          "Saturday lessons are saved. Turning Saturday off hides them from the grid - they are not deleted, and they come back if you turn Saturday on again. Continue?",
        )
      )
        return;
    }
    setSaturday(next);
    setBusyKey("saturday");
    const { error } = await supabase.from("timetable_settings").upsert(
      { school_id: schoolId, saturday: next, updated_at: new Date().toISOString() },
      { onConflict: "school_id" },
    );
    setBusyKey(null);
    if (error) {
      setSaturday(!next);
      reportWriteError(error, "Could not save the Saturday setting. Please try again.");
      return;
    }
    showToast(next ? "Saturday added to the timetable week." : "Saturday removed from the timetable week.");
  };

  // ---------------------------------------------------------- slot writes

  /** Upsert one slot, retrying without slot_type / label before
   *  migration 0055 adds those columns. */
  const upsertSlot = async (row: SlotRow) => {
    const first = await supabase
      .from("timetable_slots")
      .upsert(row, { onConflict: "class_id,day_of_week,period" });
    if (first.error && mentionsExtendedColumns(first.error)) {
      return supabase
        .from("timetable_slots")
        .upsert(stripExtendedColumns(row), {
          onConflict: "class_id,day_of_week,period",
        });
    }
    return first;
  };

  /** Insert many slots. Falls back to one-by-one so a single clash
   *  at the database does not lose the whole batch. */
  const insertSlots = async (
    rows: SlotRow[],
  ): Promise<{ inserted: number; failed: number }> => {
    if (rows.length === 0) return { inserted: 0, failed: 0 };
    let stripped = false;
    let { error } = await supabase.from("timetable_slots").insert(rows);
    if (error && mentionsExtendedColumns(error)) {
      stripped = true;
      ({ error } = await supabase
        .from("timetable_slots")
        .insert(rows.map(stripExtendedColumns)));
    }
    if (!error) return { inserted: rows.length, failed: 0 };
    let inserted = 0;
    let failed = 0;
    for (const row of rows) {
      let res = await supabase
        .from("timetable_slots")
        .insert(stripped ? stripExtendedColumns(row) : row);
      if (res.error && !stripped && mentionsExtendedColumns(res.error)) {
        stripped = true;
        res = await supabase
          .from("timetable_slots")
          .insert(stripExtendedColumns(row));
      }
      if (res.error) failed += 1;
      else inserted += 1;
    }
    return { inserted, failed };
  };

  const openCell = (day: number, period: TimetablePeriod) => {
    if (readOnly || busy || !classId) return;
    const existing = slots.find(
      (s) => s.class_id === classId && s.day_of_week === day && s.period === period.period,
    );
    setEditor({
      day,
      period: period.period,
      existingId: existing?.id ?? null,
      subjectId: existing?.subject_id ?? "",
      teacherId: existing?.teacher_id ?? "",
      room: existing?.room ?? "",
      slotType: existing?.slot_type ?? period.kind,
      label: existing?.label ?? (period.kind === "Lesson" ? "" : period.name),
    });
  };

  const saveCell = async () => {
    if (!schoolId || !editor || !classId || busy) return;
    const isLesson = editor.slotType === "Lesson";
    if (isLesson && !editor.subjectId) {
      showToast("Pick a subject for this lesson, or change the type.", "error");
      return;
    }
    const room = editor.room.trim() || null;
    const teacherId = editor.teacherId || null;
    const clash = findClash(slots, {
      id: editor.existingId,
      class_id: classId,
      day_of_week: editor.day,
      period: editor.period,
      teacher_id: teacherId,
      room,
    });
    if (clash) {
      const when = `${DAY_NAMES[editor.day - 1]}, ${periodNameOf(editor.period)}`;
      if (clash.kind === "teacher") {
        showToast(
          `Teacher clash: ${teacherNameOf(teacherId) || "That teacher"} already teaches ${classNameOf(clash.slot.class_id)} on ${when}. Pick another teacher or another period.`,
          "error",
        );
      } else if (clash.kind === "room") {
        showToast(
          `Room clash: ${room} is already used by ${classNameOf(clash.slot.class_id)} on ${when}. Pick another room or another period.`,
          "error",
        );
      } else {
        showToast(
          `That cell is already filled for ${classNameOf(classId)} on ${when}. Refresh the page and try again.`,
          "error",
        );
      }
      return;
    }
    const periodDef = effectivePeriods.find((p) => p.period === editor.period);
    const label = isLesson ? null : editor.label.trim() || editor.slotType;
    const row: SlotRow = {
      school_id: schoolId,
      class_id: classId,
      day_of_week: editor.day,
      period: editor.period,
      subject_id: isLesson ? editor.subjectId : null,
      teacher_id: teacherId,
      start_time: periodDef?.start_time ?? null,
      end_time: periodDef?.end_time ?? null,
      room,
      slot_type: editor.slotType,
      label,
    };
    setBusyKey("cell");
    const { error } = await upsertSlot(row);
    setBusyKey(null);
    if (error) {
      // Saturday (day 6) also needs migration 0055.
      if (periods.length === 0 && (isMissingTable(error) || editor.day === 6)) {
        showToast(MIGRATION_MSG, "error");
      } else {
        showToast(
          friendlyError(error, {
            duplicate:
              "That teacher or room was just booked for this period by someone else. Refresh and check the grid.",
            fallback: "Could not save this cell. Please try again.",
          }),
          "error",
        );
      }
      return;
    }
    const title = isLesson ? subjectNameOf(editor.subjectId) : label;
    const savedClassId = classId;
    setEditor(null);
    await refreshSlots();
    showToast("Timetable cell saved.");
    notify({
      classId: savedClassId,
      teacherId,
      body: `${classNameOf(savedClassId)}: ${title} on ${DAY_NAMES[editor.day - 1]}, ${periodNameOf(editor.period)}.`,
    });
  };

  const clearCell = async () => {
    if (!editor?.existingId || busy) return;
    const existing = slots.find((s) => s.id === editor.existingId);
    if (
      !window.confirm(
        `Clear ${existing ? slotTitleOf(existing) : "this cell"} from ${classNameOf(classId)} on ${DAY_NAMES[editor.day - 1]}, ${periodNameOf(editor.period)}?`,
      )
    )
      return;
    setBusyKey("cell");
    const { error } = await supabase
      .from("timetable_slots")
      .delete()
      .eq("id", editor.existingId);
    setBusyKey(null);
    if (error) {
      reportWriteError(error, "Could not clear this cell. Please try again.");
      return;
    }
    const savedClassId = classId;
    const body = `${classNameOf(savedClassId)}: ${existing ? slotTitleOf(existing) : "a lesson"} removed on ${DAY_NAMES[editor.day - 1]}, ${periodNameOf(editor.period)}.`;
    setEditor(null);
    await refreshSlots();
    showToast("Cell cleared.");
    notify({ classId: savedClassId, teacherId: existing?.teacher_id ?? null, body });
  };

  // ---------------------------------------------------------- bulk actions

  /** Plan a copy: keep slots that fit, skip clashes (teacher, room,
   *  or an already-filled target cell) and count them. */
  const planCopy = (
    source: TimetableSlot[],
    targetClassId: string,
    targetDay: (slot: TimetableSlot) => number,
  ): { rows: SlotRow[]; skipped: number } => {
    const working: TimetableSlot[] = [...slots];
    const rows: SlotRow[] = [];
    let skipped = 0;
    for (const slot of source) {
      const day = targetDay(slot);
      const clash = findClash(working, {
        class_id: targetClassId,
        day_of_week: day,
        period: slot.period,
        teacher_id: slot.teacher_id,
        room: slot.room,
      });
      if (clash) {
        skipped += 1;
        continue;
      }
      const row: SlotRow = {
        school_id: slot.school_id,
        class_id: targetClassId,
        day_of_week: day,
        period: slot.period,
        subject_id: slot.subject_id,
        teacher_id: slot.teacher_id,
        start_time: slot.start_time,
        end_time: slot.end_time,
        room: slot.room,
        slot_type: slot.slot_type,
        label: slot.label,
      };
      rows.push(row);
      working.push({ ...slot, id: `pending-${rows.length}`, class_id: targetClassId, day_of_week: day });
    }
    return { rows, skipped };
  };

  const reportCopy = (
    inserted: number,
    skipped: number,
    failed: number,
    targetClassId: string,
    body: string,
    teacherIds: (string | null)[],
  ) => {
    const parts = [`Copied ${inserted} slot${inserted === 1 ? "" : "s"}.`];
    if (skipped > 0)
      parts.push(`Skipped ${skipped} that clashed or landed on a filled cell.`);
    if (failed > 0) parts.push(`${failed} could not be saved.`);
    showToast(parts.join(" "), failed > 0 ? "error" : "success");
    if (inserted > 0) {
      // One summary notification for the class, not one per slot.
      const distinctTeachers = [...new Set(teacherIds.filter(Boolean))] as string[];
      notify({
        classId: targetClassId,
        teacherId: distinctTeachers.length === 1 ? distinctTeachers[0] : null,
        body,
      });
    }
  };

  const copyClassToClass = async () => {
    if (!classId || !copyToClassId || busy) return;
    if (copyToClassId === classId) {
      showToast("Pick a different class to copy to.", "error");
      return;
    }
    const source = slots.filter((s) => s.class_id === classId);
    if (source.length === 0) {
      showToast(`${classNameOf(classId)} has no timetable slots to copy yet.`, "error");
      return;
    }
    if (
      !window.confirm(
        `Copy the ${classNameOf(classId)} timetable (${source.length} slots) to ${classNameOf(copyToClassId)}? Slots that clash - same teacher or room at the same time, or a cell already filled in ${classNameOf(copyToClassId)} - will be skipped, and nothing already saved for ${classNameOf(copyToClassId)} is overwritten.`,
      )
    )
      return;
    const { rows, skipped } = planCopy(source, copyToClassId, (s) => s.day_of_week);
    setBusyKey("copy-class");
    const { inserted, failed } = await insertSlots(rows);
    setBusyKey(null);
    await refreshSlots();
    reportCopy(
      inserted,
      skipped,
      failed,
      copyToClassId,
      `${classNameOf(copyToClassId)}: timetable updated - copied from ${classNameOf(classId)}.`,
      rows.map((r) => r.teacher_id),
    );
  };

  const copyDayToDay = async () => {
    if (!classId || busy) return;
    const fromDay = Number(copyFromDay);
    const toDay = Number(copyToDay);
    if (fromDay === toDay) {
      showToast("Pick two different days.", "error");
      return;
    }
    const source = slots.filter(
      (s) => s.class_id === classId && s.day_of_week === fromDay,
    );
    if (source.length === 0) {
      showToast(
        `${classNameOf(classId)} has no slots on ${DAY_NAMES[fromDay - 1]} to copy.`,
        "error",
      );
      return;
    }
    if (
      !window.confirm(
        `Copy ${DAY_NAMES[fromDay - 1]} (${source.length} slots) to ${DAY_NAMES[toDay - 1]} for ${classNameOf(classId)}? Slots that clash or land on a filled cell will be skipped.`,
      )
    )
      return;
    const { rows, skipped } = planCopy(source, classId, () => toDay);
    setBusyKey("copy-day");
    const { inserted, failed } = await insertSlots(rows);
    setBusyKey(null);
    await refreshSlots();
    reportCopy(
      inserted,
      skipped,
      failed,
      classId,
      `${classNameOf(classId)}: ${DAY_NAMES[toDay - 1]} timetable updated - copied from ${DAY_NAMES[fromDay - 1]}.`,
      rows.map((r) => r.teacher_id),
    );
  };

  const clearClassTimetable = async () => {
    if (!schoolId || !classId || busy) return;
    const count = slots.filter((s) => s.class_id === classId).length;
    if (count === 0) {
      showToast(`${classNameOf(classId)} has no timetable slots to clear.`, "error");
      return;
    }
    if (
      !window.confirm(
        `Clear the whole ${classNameOf(classId)} timetable? All ${count} slots will be deleted. This cannot be undone.`,
      )
    )
      return;
    setBusyKey("clear-class");
    const { error } = await supabase
      .from("timetable_slots")
      .delete()
      .eq("school_id", schoolId)
      .eq("class_id", classId);
    setBusyKey(null);
    if (error) {
      reportWriteError(error, "Could not clear the class timetable. Please try again.");
      return;
    }
    setEditor(null);
    await refreshSlots();
    showToast(`${classNameOf(classId)} timetable cleared.`);
    notify({
      classId,
      teacherId: null,
      body: `${classNameOf(classId)}: the class timetable was cleared and will be rebuilt.`,
    });
  };

  const clearSchoolTimetable = async () => {
    if (!schoolId || busy) return;
    if (slots.length === 0) {
      showToast("There are no timetable slots to clear.", "error");
      return;
    }
    const who = schoolName || "this school";
    if (
      !window.confirm(
        `Clear the WHOLE timetable for ${who}? All ${slots.length} slots for every class will be deleted. Periods and the Saturday setting stay.`,
      )
    )
      return;
    if (
      !window.confirm(
        `Are you completely sure? This deletes every timetable slot for ${who} and cannot be undone.`,
      )
    )
      return;
    setBusyKey("clear-school");
    const { error } = await supabase
      .from("timetable_slots")
      .delete()
      .eq("school_id", schoolId);
    setBusyKey(null);
    if (error) {
      reportWriteError(error, "Could not clear the school timetable. Please try again.");
      return;
    }
    setEditor(null);
    await refreshSlots();
    showToast("Whole school timetable cleared.");
  };

  // ---------------------------------------------------------- render helpers

  const classSlots = slots.filter((s) => s.class_id === classId);
  const teacherSlots = slots.filter((s) => s.teacher_id === teacherViewId);
  const editorPeriod = editor
    ? effectivePeriods.find((p) => p.period === editor.period)
    : null;

  const periodCell = (period: TimetablePeriod) => (
    <td className="border border-line bg-mist px-2 py-2 align-top">
      <span className="font-semibold">{period.name || `Period ${period.period}`}</span>
      {period.start_time || period.end_time ? (
        <span className="block text-xs font-normal text-slate-500">
          {fmtTime(period.start_time)}-{fmtTime(period.end_time)}
        </span>
      ) : null}
      {period.kind !== "Lesson" ? (
        <span className="block text-xs font-normal text-slate-500">{period.kind}</span>
      ) : null}
    </td>
  );

  const gridHead = (
    <thead>
      <tr className="bg-mist text-left">
        <th className="border border-line px-2 py-2">Period</th>
        {days.map((day) => (
          <th key={day} className="border border-line px-2 py-2">
            {DAY_NAMES[day - 1]}
          </th>
        ))}
      </tr>
    </thead>
  );

  return (
    <div>
      <ConfigBanner />
      <PageHeader
        title="Timetable Builder"
        sub="Set the school periods once, then build each class timetable cell by cell. Teachers, pupils and parents are notified when their timetable changes."
      />
      {readOnly && (
        <div className="mb-4 rounded-xl border border-skybrand/40 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Signed in as {profile?.role.replace("_", " ")} - read-only view.
        </div>
      )}
      <Toast message={toast?.message ?? null} kind={toast?.kind} onDismiss={() => setToast(null)} />

      {!loaded ? (
        <Card>
          <p className="text-sm text-slate-500">Loading timetable...</p>
        </Card>
      ) : !schoolId ? (
        <Card>
          <p className="text-sm text-slate-500">
            No school is selected, so there is no timetable to build yet.
          </p>
        </Card>
      ) : (
        <div className="space-y-4">
          {/* Periods + Saturday */}
          <Card>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">School periods</h2>
              {!readOnly && periods.length === 0 && (
                <button
                  type="button"
                  className={btnCls}
                  disabled={busy}
                  onClick={seedPeriods}
                >
                  {busyKey === "seed" ? "Setting up..." : "Set up standard periods"}
                </button>
              )}
            </div>
            {periods.length === 0 ? (
              <p className="mb-3 text-sm text-slate-500">
                No periods set up yet. Use the standard periods button, or add
                periods one by one. Until then the grid below uses plain
                numbered periods with no times.
              </p>
            ) : (
              <ul className="mb-3 space-y-2 text-sm">
                {periods.map((period) => (
                  <li
                    key={period.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-mist px-3 py-2"
                  >
                    <span>
                      <strong>{period.name || `Period ${period.period}`}</strong>
                      <span className="text-slate-500">
                        {" "}
                        - number {period.period}
                        {period.start_time || period.end_time
                          ? `, ${fmtTime(period.start_time)}-${fmtTime(period.end_time)}`
                          : ""}
                        {period.kind !== "Lesson" ? `, ${period.kind}` : ""}
                      </span>
                    </span>
                    {!readOnly && (
                      <span className="flex gap-2">
                        <button
                          type="button"
                          className={secondaryBtnCls}
                          disabled={busy}
                          onClick={() =>
                            setPeriodForm({
                              id: period.id,
                              period: period.period,
                              name: period.name,
                              start: fmtTime(period.start_time),
                              end: fmtTime(period.end_time),
                              kind: period.kind,
                            })
                          }
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className={dangerBtnCls}
                          disabled={busy}
                          onClick={() => deletePeriod(period)}
                        >
                          Delete
                        </button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {!readOnly && periodForm && (
              <div className="mb-3 rounded-xl border border-line p-3">
                <h3 className="mb-3 text-sm font-semibold">
                  {periodForm.id
                    ? `Edit period ${periodForm.period}`
                    : `Add period ${periodForm.period}`}
                </h3>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <label className={labelCls}>Name</label>
                    <input
                      className={inputCls}
                      value={periodForm.name}
                      onChange={(e) => setPeriodForm({ ...periodForm, name: e.target.value })}
                      placeholder={`Period ${periodForm.period}`}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Start time</label>
                    <input
                      className={inputCls}
                      type="time"
                      value={periodForm.start}
                      onChange={(e) => setPeriodForm({ ...periodForm, start: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>End time</label>
                    <input
                      className={inputCls}
                      type="time"
                      value={periodForm.end}
                      onChange={(e) => setPeriodForm({ ...periodForm, end: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Kind</label>
                    <select
                      className={inputCls}
                      value={periodForm.kind}
                      onChange={(e) =>
                        setPeriodForm({ ...periodForm, kind: e.target.value as SlotType })
                      }
                    >
                      {SLOT_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className={btnCls} disabled={busy} onClick={savePeriod}>
                    {busyKey === "period"
                      ? "Saving..."
                      : periodForm.id
                        ? "Save period"
                        : "Add period"}
                  </button>
                  <button
                    type="button"
                    className={secondaryBtnCls}
                    disabled={busy}
                    onClick={() => setPeriodForm(null)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              {!readOnly && !periodForm ? (
                <button type="button" className={secondaryBtnCls} disabled={busy} onClick={openAddPeriod}>
                  Add a period
                </button>
              ) : (
                <span />
              )}
              {readOnly ? (
                <p className="text-sm text-slate-500">
                  Saturday lessons: {saturday ? "on" : "off"}.
                </p>
              ) : (
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={saturday}
                    disabled={busy}
                    onChange={(e) => toggleSaturday(e.target.checked)}
                  />
                  Include Saturday in the timetable week
                </label>
              )}
            </div>
          </Card>

          {/* View switch */}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={view === "class" ? btnCls : secondaryBtnCls}
              onClick={() => setView("class")}
            >
              Class view
            </button>
            <button
              type="button"
              className={view === "teacher" ? btnCls : secondaryBtnCls}
              onClick={() => setView("teacher")}
            >
              Teacher view
            </button>
          </div>

          {view === "class" ? (
            <Card>
              <div className="mb-3 max-w-sm">
                <SearchSelect
                  label="Class"
                  value={classId}
                  onChange={(v) => {
                    setClassId(v);
                    setEditor(null);
                    setCopyToClassId("");
                  }}
                  options={classes.map((c) => ({ value: c.id, label: c.name }))}
                  placeholder="Type to search classes"
                />
              </div>
              {classes.length === 0 ? (
                <p className="text-sm text-slate-500">
                  No classes yet - add classes first, then build their timetables here.
                </p>
              ) : !classId ? (
                <p className="text-sm text-slate-500">Pick a class to see its timetable.</p>
              ) : (
                <>
                  <p className="mb-3 text-xs text-slate-500">
                    {classSlots.length === 0
                      ? `No slots saved for ${classNameOf(classId)} yet.`
                      : `${classSlots.length} slot${classSlots.length === 1 ? "" : "s"} saved for ${classNameOf(classId)}.`}
                    {!readOnly ? " Click any cell to add or change it." : ""}
                  </p>

                  {!readOnly && editor && (
                    <div className="mb-4 rounded-xl border border-line p-3">
                      <h3 className="mb-3 text-sm font-semibold">
                        {classNameOf(classId)} - {DAY_NAMES[editor.day - 1]},{" "}
                        {periodNameOf(editor.period)}
                        {editorPeriod?.start_time || editorPeriod?.end_time
                          ? ` (${fmtTime(editorPeriod?.start_time ?? null)}-${fmtTime(editorPeriod?.end_time ?? null)})`
                          : ""}
                      </h3>
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        <div>
                          <label className={labelCls}>Type</label>
                          <select
                            className={inputCls}
                            value={editor.slotType}
                            onChange={(e) =>
                              setEditor({ ...editor, slotType: e.target.value as SlotType })
                            }
                          >
                            {SLOT_TYPES.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                        </div>
                        {editor.slotType === "Lesson" ? (
                          <SearchSelect
                            label="Subject"
                            value={editor.subjectId}
                            onChange={(v) => setEditor({ ...editor, subjectId: v })}
                            options={subjects.map((s) => ({ value: s.id, label: s.name }))}
                            placeholder="Type to search subjects"
                            required
                          />
                        ) : (
                          <div>
                            <label className={labelCls}>Label</label>
                            <input
                              className={inputCls}
                              value={editor.label}
                              onChange={(e) => setEditor({ ...editor, label: e.target.value })}
                              placeholder={editor.slotType}
                            />
                          </div>
                        )}
                        <SearchSelect
                          label="Teacher"
                          value={editor.teacherId}
                          onChange={(v) => setEditor({ ...editor, teacherId: v })}
                          options={teachers.map((t) => ({
                            value: t.id,
                            label: `${t.first_name} ${t.last_name}`,
                          }))}
                          placeholder="Type to search teachers"
                        />
                        <div>
                          <label className={labelCls}>Room</label>
                          <input
                            className={inputCls}
                            value={editor.room}
                            onChange={(e) => setEditor({ ...editor, room: e.target.value })}
                            placeholder="e.g. Lab 1"
                          />
                        </div>
                      </div>
                      {subjects.length === 0 && editor.slotType === "Lesson" && (
                        <p className="mt-2 text-xs text-slate-500">
                          No subjects yet - add subjects first, or use a non-lesson type.
                        </p>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button type="button" className={btnCls} disabled={busy} onClick={saveCell}>
                          {busyKey === "cell" ? "Saving..." : "Save cell"}
                        </button>
                        {editor.existingId && (
                          <button type="button" className={dangerBtnCls} disabled={busy} onClick={clearCell}>
                            Clear cell
                          </button>
                        )}
                        <button
                          type="button"
                          className={secondaryBtnCls}
                          disabled={busy}
                          onClick={() => setEditor(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-sm">
                      {gridHead}
                      <tbody>
                        {effectivePeriods.map((period) => (
                          <tr key={period.period}>
                            {periodCell(period)}
                            {days.map((day) => {
                              const slot = classSlots.find(
                                (s) => s.day_of_week === day && s.period === period.period,
                              );
                              const isEditing =
                                editor?.day === day && editor?.period === period.period;
                              return (
                                <td
                                  key={day}
                                  className={`border border-line px-2 py-2 align-top ${
                                    slot && slot.slot_type !== "Lesson" ? "bg-mist" : ""
                                  } ${isEditing ? "outline outline-2 outline-royal" : ""}`}
                                >
                                  <button
                                    type="button"
                                    className="block min-h-10 w-full text-left"
                                    aria-label={`${DAY_NAMES[day - 1]}, ${periodNameOf(period.period)}${slot ? `: ${slotTitleOf(slot)}` : ": empty"}`}
                                    onClick={() => openCell(day, period)}
                                  >
                                    {slot ? (
                                      <>
                                        <strong>{slotTitleOf(slot)}</strong>
                                        {teacherNameOf(slot.teacher_id) || slot.room ? (
                                          <span className="block text-xs text-slate-500">
                                            {[
                                              teacherNameOf(slot.teacher_id),
                                              slot.room ?? "",
                                            ]
                                              .filter(Boolean)
                                              .join(" - ")}
                                          </span>
                                        ) : null}
                                      </>
                                    ) : (
                                      <span className="text-slate-400">
                                        {readOnly ? "-" : "+"}
                                      </span>
                                    )}
                                  </button>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </Card>
          ) : (
            <Card>
              <div className="mb-3 max-w-sm">
                <SearchSelect
                  label="Teacher"
                  value={teacherViewId}
                  onChange={setTeacherViewId}
                  options={teachers.map((t) => ({
                    value: t.id,
                    label: `${t.first_name} ${t.last_name}`,
                  }))}
                  placeholder="Type to search teachers"
                />
              </div>
              {teachers.length === 0 ? (
                <p className="text-sm text-slate-500">No teachers yet.</p>
              ) : !teacherViewId ? (
                <p className="text-sm text-slate-500">
                  Pick a teacher to see their week across all classes.
                </p>
              ) : (
                <>
                  <p className="mb-3 text-xs text-slate-500">
                    {teacherSlots.length === 0
                      ? `${teacherNameOf(teacherViewId)} has no timetable slots yet.`
                      : `${teacherNameOf(teacherViewId)} - ${teacherSlots.length} slot${teacherSlots.length === 1 ? "" : "s"} a week.`}{" "}
                    Read-only here - make changes in the class view.
                  </p>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-sm">
                      {gridHead}
                      <tbody>
                        {effectivePeriods.map((period) => (
                          <tr key={period.period}>
                            {periodCell(period)}
                            {days.map((day) => {
                              const slot = teacherSlots.find(
                                (s) => s.day_of_week === day && s.period === period.period,
                              );
                              return (
                                <td
                                  key={day}
                                  className={`border border-line px-2 py-2 align-top ${
                                    slot && slot.slot_type !== "Lesson" ? "bg-mist" : ""
                                  }`}
                                >
                                  {slot ? (
                                    <>
                                      <strong>{slotTitleOf(slot)}</strong>
                                      <span className="block text-xs text-slate-500">
                                        {[classNameOf(slot.class_id), slot.room ?? ""]
                                          .filter(Boolean)
                                          .join(" - ")}
                                      </span>
                                    </>
                                  ) : (
                                    <span className="text-slate-400">-</span>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </Card>
          )}

          {/* Bulk actions */}
          {!readOnly && (
            <Card>
              <h2 className="mb-1 font-semibold">Copy and clear</h2>
              <p className="mb-4 text-xs text-slate-500">
                Copies never overwrite a filled cell. Slots that clash - same
                teacher or room at the same time - are skipped and counted in
                the report.
              </p>
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-line p-3">
                  <h3 className="mb-2 text-sm font-semibold">
                    Copy this class timetable to another class
                  </h3>
                  <p className="mb-3 text-xs text-slate-500">
                    From {classId ? classNameOf(classId) : "the class picked above"}.
                  </p>
                  <SearchSelect
                    label="Copy to class"
                    value={copyToClassId}
                    onChange={setCopyToClassId}
                    options={classes
                      .filter((c) => c.id !== classId)
                      .map((c) => ({ value: c.id, label: c.name }))}
                    placeholder="Type to search classes"
                  />
                  <button
                    type="button"
                    className={`${btnCls} mt-3`}
                    disabled={busy || !classId || !copyToClassId}
                    onClick={copyClassToClass}
                  >
                    {busyKey === "copy-class" ? "Copying..." : "Copy timetable"}
                  </button>
                </div>

                <div className="rounded-xl border border-line p-3">
                  <h3 className="mb-2 text-sm font-semibold">
                    Copy one day to another day
                  </h3>
                  <p className="mb-3 text-xs text-slate-500">
                    For {classId ? classNameOf(classId) : "the class picked above"}.
                  </p>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className={labelCls}>From day</label>
                      <select
                        className={inputCls}
                        value={copyFromDay}
                        onChange={(e) => setCopyFromDay(e.target.value)}
                      >
                        {days.map((day) => (
                          <option key={day} value={day}>
                            {DAY_NAMES[day - 1]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className={labelCls}>To day</label>
                      <select
                        className={inputCls}
                        value={copyToDay}
                        onChange={(e) => setCopyToDay(e.target.value)}
                      >
                        {days.map((day) => (
                          <option key={day} value={day}>
                            {DAY_NAMES[day - 1]}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`${btnCls} mt-3`}
                    disabled={busy || !classId}
                    onClick={copyDayToDay}
                  >
                    {busyKey === "copy-day" ? "Copying..." : "Copy day"}
                  </button>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
                <button
                  type="button"
                  className={dangerBtnCls}
                  disabled={busy || !classId}
                  onClick={clearClassTimetable}
                >
                  {busyKey === "clear-class"
                    ? "Clearing..."
                    : `Clear ${classId ? classNameOf(classId) : "class"} timetable`}
                </button>
                <button
                  type="button"
                  className={dangerBtnCls}
                  disabled={busy}
                  onClick={clearSchoolTimetable}
                >
                  {busyKey === "clear-school"
                    ? "Clearing..."
                    : "Clear whole school timetable"}
                </button>
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
