// Duty roster (admin, migration 0055).
//
// Duty types, one-off and weekly-repeating assignments, a fair
// rotation helper, the week roster with Seen status, and swap
// request approvals. Assigned teachers get a bell + phone push at
// once (notifyDutyTeachers); reminders are on-load
// (ensureDutyReminders). Before migration 0055 runs live, the page
// shows MIGRATION_MSG plainly instead of crashing.

"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { useAuth, useCanManage } from "@/lib/auth";
import { friendlyError } from "@/lib/friendly-error";
import {
  SEED_DUTY_TYPES,
  dutyWhen,
  ensureDutyReminders,
  isMissingTable,
  MIGRATION_MSG,
  notifyDutyTeachers,
  type DutyAssignment,
  type DutyStaff,
  type DutySwap,
  type DutyType,
} from "@/lib/duty";
import { profileIdsForTeachers } from "@/lib/timetable";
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

type TeacherOption = { id: string; name: string };
type ToastState = { text: string; kind: "success" | "error" } | null;
type RotationRow = { date: string; teacherIds: string[] };

// Local-date helpers (no UTC shift): dates stay YYYY-MM-DD strings.
function toIso(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function todayIso(): string {
  return toIso(new Date());
}
function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  return toIso(d);
}
function mondayOf(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  const shift = (d.getDay() + 6) % 7; // Monday = 0
  d.setDate(d.getDate() - shift);
  return toIso(d);
}
function dayLabel(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "short",
  });
}
function timeLabel(a: DutyAssignment): string {
  if (!a.start_time) return "No time set";
  return `${a.start_time.slice(0, 5)}${a.end_time ? `-${a.end_time.slice(0, 5)}` : ""}`;
}

/** Searchable multi-select for staff: search input, checkbox list,
 *  selected teachers shown as removable chips. */
function StaffPicker({
  label,
  teachers,
  selected,
  onChange,
  disabled,
}: {
  label: string;
  teachers: TeacherOption[];
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = q
    ? teachers.filter((t) => t.name.toLowerCase().includes(q))
    : teachers;
  const toggle = (id: string) =>
    onChange(
      selected.includes(id)
        ? selected.filter((x) => x !== id)
        : [...selected, id],
    );
  return (
    <div>
      <label className={labelCls}>
        {label}
        {selected.length > 0 ? ` (${selected.length} picked)` : ""}
      </label>
      {selected.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {selected.map((id) => (
            <span
              key={id}
              className="inline-flex items-center gap-1 rounded-full bg-mist px-2.5 py-1 text-xs font-medium"
            >
              {teachers.find((t) => t.id === id)?.name ?? "A teacher"}
              <button
                type="button"
                aria-label="Remove"
                className="font-bold text-slate-500 hover:text-royal"
                disabled={disabled}
                onClick={() => toggle(id)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <input
        className={inputCls}
        value={query}
        disabled={disabled}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search staff by name..."
      />
      <div className="mt-2 max-h-44 space-y-0.5 overflow-y-auto rounded-lg border border-line p-2">
        {shown.length === 0 && (
          <p className="px-1 py-1 text-sm text-slate-500">
            {teachers.length === 0
              ? "No teachers on record yet."
              : "No staff match that search."}
          </p>
        )}
        {shown.map((t) => (
          <label
            key={t.id}
            className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-mist"
          >
            <input
              type="checkbox"
              className="h-4 w-4 shrink-0"
              checked={selected.includes(t.id)}
              disabled={disabled}
              onChange={() => toggle(t.id)}
            />
            <span>{t.name}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

export default function DutyRosterContent() {
  const { schoolId, profile, loading: authLoading } = useAuth();
  const canManage = useCanManage();
  const readOnly = !!profile && !canManage;

  const [types, setTypes] = useState<DutyType[]>([]);
  const [assignments, setAssignments] = useState<DutyAssignment[]>([]);
  const [staffRows, setStaffRows] = useState<DutyStaff[]>([]);
  const [swaps, setSwaps] = useState<DutySwap[]>([]);
  const [teachers, setTeachers] = useState<TeacherOption[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [migrationMissing, setMigrationMissing] = useState(false);
  const [toast, setToast] = useState<ToastState>(null);
  // One busy key at a time; the ref also blocks a fast double tap
  // before React re-renders the disabled button.
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);

  const [weekStart, setWeekStart] = useState(() => mondayOf(todayIso()));

  // Duty type form.
  const [typeName, setTypeName] = useState("");
  const [typeStart, setTypeStart] = useState("");
  const [typeEnd, setTypeEnd] = useState("");

  // Create assignment form.
  const [assignTypeId, setAssignTypeId] = useState("");
  const [assignDate, setAssignDate] = useState(todayIso());
  const [assignStart, setAssignStart] = useState("");
  const [assignEnd, setAssignEnd] = useState("");
  const [assignLocation, setAssignLocation] = useState("");
  const [assignNote, setAssignNote] = useState("");
  const [assignStaff, setAssignStaff] = useState<string[]>([]);
  const [repeatWeeks, setRepeatWeeks] = useState("1");

  // Rotation helper. Preview is a snapshot; changing any input
  // clears it so Confirm never saves a stale rotation.
  const [rotTypeId, setRotTypeId] = useState("");
  const [rotStaff, setRotStaff] = useState<string[]>([]);
  const [rotStart, setRotStart] = useState(todayIso());
  const [rotWeeks, setRotWeeks] = useState("4");
  const [rotPerWeek, setRotPerWeek] = useState("1");
  const [rotLocation, setRotLocation] = useState("");
  const [rotPreview, setRotPreview] = useState<RotationRow[] | null>(null);

  // Inline edit of one assignment.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDate, setEditDate] = useState("");
  const [editStart, setEditStart] = useState("");
  const [editEnd, setEditEnd] = useState("");
  const [editLocation, setEditLocation] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editStaff, setEditStaff] = useState<string[]>([]);

  const say = (text: string, kind: "success" | "error" = "success") =>
    setToast({ text, kind });

  const load = async () => {
    if (!schoolId) return;
    const [typesRes, assignRes, staffRes, swapsRes, peopleRes] =
      await Promise.all([
        supabase
          .from("duty_types")
          .select("*")
          .eq("school_id", schoolId)
          .order("name"),
        supabase
          .from("duty_assignments")
          .select("*")
          .eq("school_id", schoolId)
          .order("duty_date")
          .order("start_time"),
        supabase
          .from("duty_assignment_staff")
          .select("*")
          .eq("school_id", schoolId),
        supabase
          .from("duty_swap_requests")
          .select("*")
          .eq("school_id", schoolId)
          .eq("status", "Pending")
          .order("created_at"),
        // Names via the school_people RPC (migration 0040), as in
        // extra-lessons: direct teacher reads can be blocked by RLS.
        supabase.rpc("school_people", { p_school_id: schoolId }),
      ]);
    const firstError =
      typesRes.error ?? assignRes.error ?? staffRes.error ?? swapsRes.error;
    if (firstError && isMissingTable(firstError)) {
      setMigrationMissing(true);
      setLoaded(true);
      return;
    }
    setMigrationMissing(false);
    setTypes((typesRes.data as DutyType[] | null) ?? []);
    setAssignments((assignRes.data as DutyAssignment[] | null) ?? []);
    setStaffRows((staffRes.data as DutyStaff[] | null) ?? []);
    setSwaps((swapsRes.data as DutySwap[] | null) ?? []);
    const people = (peopleRes.data as {
      teachers?: { id: string; first_name: string; last_name: string }[];
    } | null) ?? {};
    let options: TeacherOption[] = (people.teachers ?? []).map((t) => ({
      id: t.id,
      name: `${t.first_name} ${t.last_name}`.trim(),
    }));
    if (options.length === 0) {
      // Fall back to a direct read (admins can read teachers).
      const { data } = await supabase
        .from("teachers")
        .select("id, first_name, last_name")
        .eq("school_id", schoolId)
        .order("last_name");
      options = (
        (data as { id: string; first_name: string; last_name: string }[] | null) ??
        []
      ).map((t) => ({ id: t.id, name: `${t.first_name} ${t.last_name}`.trim() }));
    }
    options.sort((a, b) => a.name.localeCompare(b.name));
    setTeachers(options);
    setLoaded(true);
  };

  useEffect(() => {
    if (isSupabaseConfigured && !authLoading && schoolId) {
      load();
      void ensureDutyReminders(schoolId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, schoolId]);

  const teacherName = (id: string) =>
    teachers.find((t) => t.id === id)?.name ?? "A teacher";
  const typeNameOf = (id: string) =>
    types.find((t) => t.id === id)?.name ?? "Duty";
  const staffOf = (assignmentId: string) =>
    staffRows.filter((r) => r.assignment_id === assignmentId);

  /** Run an action under the busy guard. Returns false if one is
   *  already running. */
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

  /** Insert assignment rows plus their staff rows. Rolls the
   *  assignments back if the staff insert fails. Returns the
   *  inserted assignments, or null after showing an error toast. */
  const insertAssignmentsWithStaff = async (
    rows: { assignment: Record<string, unknown>; teacherIds: string[] }[],
  ): Promise<DutyAssignment[] | null> => {
    if (!schoolId) return null;
    const { data, error } = await supabase
      .from("duty_assignments")
      .insert(rows.map((r) => r.assignment))
      .select("*");
    if (error || !data) {
      say(
        isMissingTable(error)
          ? MIGRATION_MSG
          : friendlyError(error, "Could not save the duty. Please try again."),
        "error",
      );
      return null;
    }
    const inserted = data as DutyAssignment[];
    const allTeacherIds = [...new Set(rows.flatMap((r) => r.teacherIds))];
    const profileMap = await profileIdsForTeachers(schoolId, allTeacherIds);
    // Match inserted rows back to inputs by date + type; inserts
    // return in input order, but do not rely on it alone.
    const staffInsert: Record<string, unknown>[] = [];
    inserted.forEach((a, i) => {
      const teacherIds = rows[i]?.teacherIds ?? [];
      for (const teacherId of teacherIds) {
        staffInsert.push({
          assignment_id: a.id,
          school_id: schoolId,
          teacher_id: teacherId,
          profile_id: profileMap[teacherId] ?? null,
        });
      }
    });
    if (staffInsert.length > 0) {
      const { error: staffError } = await supabase
        .from("duty_assignment_staff")
        .insert(staffInsert);
      if (staffError) {
        await supabase
          .from("duty_assignments")
          .delete()
          .in("id", inserted.map((a) => a.id));
        say(
          isMissingTable(staffError)
            ? MIGRATION_MSG
            : friendlyError(staffError, "Could not save the duty staff. Please try again."),
          "error",
        );
        return null;
      }
    }
    return inserted;
  };

  // ---- Duty types -------------------------------------------------

  const seedTypes = () =>
    run("seed-types", async () => {
      if (!schoolId) return;
      const existing = new Set(types.map((t) => t.name.trim().toLowerCase()));
      const toAdd = SEED_DUTY_TYPES.filter(
        (n) => !existing.has(n.toLowerCase()),
      );
      if (toAdd.length === 0) {
        say("The standard duty types are already there.");
        return;
      }
      const { error } = await supabase
        .from("duty_types")
        .insert(toAdd.map((name) => ({ school_id: schoolId, name })));
      if (error) {
        say(
          isMissingTable(error)
            ? MIGRATION_MSG
            : friendlyError(error, "Could not add the standard duty types."),
          "error",
        );
        return;
      }
      say(`Added ${toAdd.length} standard duty types.`);
      await load();
    });

  const addType = (e: FormEvent) => {
    e.preventDefault();
    if (!typeName.trim()) {
      say("Give the duty type a name first.", "error");
      return;
    }
    if (typeStart && typeEnd && typeEnd <= typeStart) {
      say("The default end time must be after the start time.", "error");
      return;
    }
    void run("add-type", async () => {
      if (!schoolId) return;
      const { error } = await supabase.from("duty_types").insert({
        school_id: schoolId,
        name: typeName.trim(),
        default_start: typeStart || null,
        default_end: typeEnd || null,
      });
      if (error) {
        say(
          isMissingTable(error)
            ? MIGRATION_MSG
            : friendlyError(error, {
                duplicate: `A duty type called "${typeName.trim()}" already exists.`,
                fallback: "Could not add the duty type. Please try again.",
              }),
          "error",
        );
        return;
      }
      say(`Duty type "${typeName.trim()}" added.`);
      setTypeName("");
      setTypeStart("");
      setTypeEnd("");
      await load();
    });
  };

  const deleteType = (t: DutyType) => {
    const used = assignments.filter((a) => a.duty_type_id === t.id).length;
    if (
      !window.confirm(
        used > 0
          ? `Delete the duty type "${t.name}"? Its ${used} rostered dut${used === 1 ? "y" : "ies"} will be deleted too.`
          : `Delete the duty type "${t.name}"?`,
      )
    )
      return;
    void run(`delete-type-${t.id}`, async () => {
      const { error } = await supabase
        .from("duty_types")
        .delete()
        .eq("id", t.id);
      if (error) {
        say(
          friendlyError(
            error,
            "Could not delete that duty type. Please try again.",
          ),
          "error",
        );
        return;
      }
      say(`Duty type "${t.name}" deleted.`);
      await load();
    });
  };

  // ---- Create assignment ------------------------------------------

  const pickAssignType = (id: string) => {
    setAssignTypeId(id);
    const t = types.find((x) => x.id === id);
    setAssignStart(t?.default_start ? t.default_start.slice(0, 5) : "");
    setAssignEnd(t?.default_end ? t.default_end.slice(0, 5) : "");
  };

  const createAssignment = (e: FormEvent) => {
    e.preventDefault();
    const weeks = Number(repeatWeeks);
    if (!assignTypeId) return say("Pick a duty type first.", "error");
    if (!assignDate) return say("Pick a date first.", "error");
    if (assignStaff.length === 0)
      return say("Pick at least one staff member for this duty.", "error");
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > 12)
      return say("Repeat must be between 1 and 12 weeks.", "error");
    if (assignStart && assignEnd && assignEnd <= assignStart)
      return say("The end time must be after the start time.", "error");
    void run("create-assignment", async () => {
      if (!schoolId) return;
      const repeatGroup = weeks > 1 ? crypto.randomUUID() : null;
      const rows = Array.from({ length: weeks }, (_, i) => ({
        assignment: {
          school_id: schoolId,
          duty_type_id: assignTypeId,
          duty_date: addDays(assignDate, i * 7),
          start_time: assignStart || null,
          end_time: assignEnd || null,
          location: assignLocation.trim() || null,
          note: assignNote.trim() || null,
          repeat_group: repeatGroup,
          created_by: profile?.id ?? null,
        },
        teacherIds: assignStaff,
      }));
      const inserted = await insertAssignmentsWithStaff(rows);
      if (!inserted || inserted.length === 0) return;
      const name = typeNameOf(assignTypeId);
      await notifyDutyTeachers({
        schoolId,
        teacherIds: assignStaff,
        actorProfileId: profile?.id ?? null,
        title: `Duty assigned: ${name}`,
        body:
          `${name} - ${dutyWhen(inserted[0])}` +
          (weeks > 1 ? `, repeating weekly for ${weeks} weeks` : "") +
          (assignLocation.trim() ? ` at ${assignLocation.trim()}` : "") +
          ". Please open My duties and tap Seen.",
      });
      say(
        weeks > 1
          ? `${name} rostered weekly for ${weeks} weeks. Staff have been notified.`
          : `${name} rostered. Staff have been notified.`,
      );
      setAssignStaff([]);
      setAssignNote("");
      setRepeatWeeks("1");
      setWeekStart(mondayOf(assignDate));
      await load();
    });
  };

  // ---- Rotation helper --------------------------------------------

  const buildPreview = () => {
    const weeks = Number(rotWeeks);
    const perWeek = Number(rotPerWeek);
    if (!rotTypeId) return say("Pick a duty type for the rotation.", "error");
    if (!rotStart) return say("Pick a start date for the rotation.", "error");
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > 26)
      return say("Rotation weeks must be between 1 and 26.", "error");
    if (!Number.isInteger(perWeek) || perWeek < 1)
      return say("Staff per week must be at least 1.", "error");
    if (rotStaff.length < perWeek)
      return say(
        `Pick at least ${perWeek} staff for the pool, so nobody doubles up in one week.`,
        "error",
      );
    // Fair rotation: each week takes the next staff in the pool,
    // wrapping around, so turns stay as even as possible.
    const rows: RotationRow[] = Array.from({ length: weeks }, (_, w) => ({
      date: addDays(rotStart, w * 7),
      teacherIds: Array.from(
        { length: perWeek },
        (_, k) => rotStaff[(w * perWeek + k) % rotStaff.length],
      ),
    }));
    setRotPreview(rows);
  };

  const confirmRotation = () => {
    if (!rotPreview || rotPreview.length === 0) return;
    void run("confirm-rotation", async () => {
      if (!schoolId) return;
      const t = types.find((x) => x.id === rotTypeId);
      const repeatGroup = crypto.randomUUID();
      const rows = rotPreview.map((r) => ({
        assignment: {
          school_id: schoolId,
          duty_type_id: rotTypeId,
          duty_date: r.date,
          start_time: t?.default_start ?? null,
          end_time: t?.default_end ?? null,
          location: rotLocation.trim() || null,
          note: null,
          repeat_group: repeatGroup,
          created_by: profile?.id ?? null,
        },
        teacherIds: r.teacherIds,
      }));
      const inserted = await insertAssignmentsWithStaff(rows);
      if (!inserted || inserted.length === 0) return;
      const name = typeNameOf(rotTypeId);
      // One summary notification per teacher, listing their dates.
      const datesByTeacher = new Map<string, DutyAssignment[]>();
      inserted.forEach((a, i) => {
        for (const teacherId of rotPreview[i]?.teacherIds ?? []) {
          const list = datesByTeacher.get(teacherId) ?? [];
          list.push(a);
          datesByTeacher.set(teacherId, list);
        }
      });
      for (const [teacherId, list] of datesByTeacher) {
        await notifyDutyTeachers({
          schoolId,
          teacherIds: [teacherId],
          actorProfileId: profile?.id ?? null,
          title: `Duty rotation: ${name}`,
          body:
            `You are on ${name} on: ${list.map((a) => dutyWhen(a)).join("; ")}` +
            (rotLocation.trim() ? ` at ${rotLocation.trim()}` : "") +
            ". Please open My duties and tap Seen.",
        });
      }
      say(`Rotation saved for ${rotPreview.length} weeks. Staff have been notified.`);
      setWeekStart(mondayOf(rotStart));
      setRotPreview(null);
      await load();
    });
  };

  // ---- Edit / delete assignment -----------------------------------

  const startEdit = (a: DutyAssignment) => {
    setEditingId(a.id);
    setEditDate(a.duty_date);
    setEditStart(a.start_time ? a.start_time.slice(0, 5) : "");
    setEditEnd(a.end_time ? a.end_time.slice(0, 5) : "");
    setEditLocation(a.location ?? "");
    setEditNote(a.note ?? "");
    setEditStaff(staffOf(a.id).map((r) => r.teacher_id));
  };

  const saveEdit = (a: DutyAssignment) => {
    if (!editDate) return say("Pick a date first.", "error");
    if (editStaff.length === 0)
      return say("Keep at least one staff member on this duty, or delete it.", "error");
    if (editStart && editEnd && editEnd <= editStart)
      return say("The end time must be after the start time.", "error");
    void run(`edit-${a.id}`, async () => {
      if (!schoolId) return;
      const { error } = await supabase
        .from("duty_assignments")
        .update({
          duty_date: editDate,
          start_time: editStart || null,
          end_time: editEnd || null,
          location: editLocation.trim() || null,
          note: editNote.trim() || null,
        })
        .eq("id", a.id);
      if (error) {
        say(friendlyError(error, "Could not save the changes. Please try again."), "error");
        return;
      }
      const before = staffOf(a.id).map((r) => r.teacher_id);
      const added = editStaff.filter((id) => !before.includes(id));
      const removed = before.filter((id) => !editStaff.includes(id));
      const kept = editStaff.filter((id) => before.includes(id));
      if (removed.length > 0) {
        await supabase
          .from("duty_assignment_staff")
          .delete()
          .eq("assignment_id", a.id)
          .in("teacher_id", removed);
      }
      if (added.length > 0) {
        const profileMap = await profileIdsForTeachers(schoolId, added);
        const { error: staffError } = await supabase
          .from("duty_assignment_staff")
          .insert(
            added.map((teacherId) => ({
              assignment_id: a.id,
              school_id: schoolId,
              teacher_id: teacherId,
              profile_id: profileMap[teacherId] ?? null,
            })),
          );
        if (staffError) {
          say(
            friendlyError(staffError, "Duty updated, but the new staff could not be added."),
            "error",
          );
          setEditingId(null);
          await load();
          return;
        }
      }
      const updated: DutyAssignment = {
        ...a,
        duty_date: editDate,
        start_time: editStart || null,
        end_time: editEnd || null,
        location: editLocation.trim() || null,
        note: editNote.trim() || null,
      };
      const name = typeNameOf(a.duty_type_id);
      const where = updated.location ? ` at ${updated.location}` : "";
      if (added.length > 0) {
        await notifyDutyTeachers({
          schoolId,
          teacherIds: added,
          actorProfileId: profile?.id ?? null,
          title: `Duty assigned: ${name}`,
          body: `${name} - ${dutyWhen(updated)}${where}. Please open My duties and tap Seen.`,
        });
      }
      if (removed.length > 0) {
        await notifyDutyTeachers({
          schoolId,
          teacherIds: removed,
          actorProfileId: profile?.id ?? null,
          title: `Duty removed: ${name}`,
          body: `You are no longer on ${name} - ${dutyWhen(updated)}${where}.`,
        });
      }
      const detailsChanged =
        a.duty_date !== editDate ||
        (a.start_time?.slice(0, 5) ?? "") !== editStart ||
        (a.end_time?.slice(0, 5) ?? "") !== editEnd ||
        (a.location ?? "") !== editLocation.trim();
      if (detailsChanged && kept.length > 0) {
        await notifyDutyTeachers({
          schoolId,
          teacherIds: kept,
          actorProfileId: profile?.id ?? null,
          title: `Duty updated: ${name}`,
          body: `${name} is now ${dutyWhen(updated)}${where}.`,
        });
      }
      say("Duty updated. Affected staff have been notified.");
      setEditingId(null);
      await load();
    });
  };

  const deleteAssignment = (a: DutyAssignment) => {
    const name = typeNameOf(a.duty_type_id);
    if (
      !window.confirm(
        `Delete ${name} on ${dayLabel(a.duty_date)}? The staff on it will be told.`,
      )
    )
      return;
    void run(`delete-${a.id}`, async () => {
      if (!schoolId) return;
      const teacherIds = staffOf(a.id).map((r) => r.teacher_id);
      let { error } = await supabase
        .from("duty_assignments")
        .delete()
        .eq("id", a.id);
      if (error) {
        // No cascade on the staff / swap rows: clear them, retry.
        await supabase
          .from("duty_assignment_staff")
          .delete()
          .eq("assignment_id", a.id);
        await supabase
          .from("duty_swap_requests")
          .delete()
          .eq("assignment_id", a.id);
        ({ error } = await supabase
          .from("duty_assignments")
          .delete()
          .eq("id", a.id));
      }
      if (error) {
        say(friendlyError(error, "Could not delete that duty. Please try again."), "error");
        return;
      }
      if (teacherIds.length > 0) {
        await notifyDutyTeachers({
          schoolId,
          teacherIds,
          actorProfileId: profile?.id ?? null,
          title: `Duty cancelled: ${name}`,
          body: `${name} - ${dutyWhen(a)}${a.location ? ` at ${a.location}` : ""} has been cancelled. You are no longer on it.`,
        });
      }
      say("Duty deleted. Staff have been notified.");
      if (editingId === a.id) setEditingId(null);
      await load();
    });
  };

  // ---- Swap requests ----------------------------------------------

  const decideSwap = (swap: DutySwap, approve: boolean) => {
    void run(`swap-${swap.id}`, async () => {
      if (!schoolId) return;
      const assignment = assignments.find((a) => a.id === swap.assignment_id);
      const name = assignment ? typeNameOf(assignment.duty_type_id) : "Duty";
      const when = assignment ? dutyWhen(assignment) : "";
      if (approve && swap.target_teacher_id && assignment) {
        const rows = staffOf(assignment.id);
        const requesterRow = rows.find(
          (r) => r.teacher_id === swap.requester_teacher_id,
        );
        const targetAlreadyOn = rows.some(
          (r) => r.teacher_id === swap.target_teacher_id,
        );
        if (requesterRow && targetAlreadyOn) {
          await supabase
            .from("duty_assignment_staff")
            .delete()
            .eq("id", requesterRow.id);
        } else if (requesterRow) {
          const profileMap = await profileIdsForTeachers(schoolId, [
            swap.target_teacher_id,
          ]);
          const { error } = await supabase
            .from("duty_assignment_staff")
            .update({
              teacher_id: swap.target_teacher_id,
              profile_id: profileMap[swap.target_teacher_id] ?? null,
              acked_at: null,
              reminded_evening_at: null,
              reminded_hour_at: null,
            })
            .eq("id", requesterRow.id);
          if (error) {
            say(
              friendlyError(error, "Could not hand the duty over. Please try again."),
              "error",
            );
            return;
          }
        }
      }
      const { error } = await supabase
        .from("duty_swap_requests")
        .update({ status: approve ? "Approved" : "Declined" })
        .eq("id", swap.id);
      if (error) {
        say(friendlyError(error, "Could not save that decision. Please try again."), "error");
        return;
      }
      if (approve) {
        await notifyDutyTeachers({
          schoolId,
          teacherIds: [swap.requester_teacher_id],
          actorProfileId: profile?.id ?? null,
          title: `Swap approved: ${name}`,
          body: swap.target_teacher_id
            ? `Your swap for ${name} - ${when} was approved. ${teacherName(swap.target_teacher_id)} now covers it.`
            : `Your swap for ${name} - ${when} was approved. The admin will update the roster.`,
        });
        if (swap.target_teacher_id) {
          await notifyDutyTeachers({
            schoolId,
            teacherIds: [swap.target_teacher_id],
            actorProfileId: profile?.id ?? null,
            title: `Duty assigned: ${name}`,
            body: `You now cover ${name} - ${when}${assignment?.location ? ` at ${assignment.location}` : ""} (swap from ${teacherName(swap.requester_teacher_id)}). Please open My duties and tap Seen.`,
          });
        }
        say(
          swap.target_teacher_id
            ? "Swap approved and the duty handed over. Both teachers have been notified."
            : "Swap approved. Edit the roster to put a replacement on this duty.",
        );
      } else {
        await notifyDutyTeachers({
          schoolId,
          teacherIds: [swap.requester_teacher_id],
          actorProfileId: profile?.id ?? null,
          title: `Swap declined: ${name}`,
          body: `Your swap request for ${name} - ${when} was declined. You are still on this duty.`,
        });
        say("Swap declined. The teacher has been notified.");
      }
      await load();
    });
  };

  // ---- Render -----------------------------------------------------

  const typeOptions = types.map((t) => ({ value: t.id, label: t.name }));
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const anyBusy = busy !== null;

  return (
    <div>
      <ConfigBanner />
      <PageHeader
        title="Duty roster"
        sub="Gate, break, assembly and other duties. Staff are notified at once, with a reminder the evening before and about 1 hour before."
      />
      <Toast message={toast?.text ?? null} kind={toast?.kind} onDismiss={() => setToast(null)} />
      {readOnly && (
        <div className="mb-4 rounded-xl border border-skybrand/40 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Signed in as {profile?.role.replace("_", " ")} - read-only view.
        </div>
      )}

      {migrationMissing ? (
        <Card>
          <p className="text-sm text-slate-600">{MIGRATION_MSG}</p>
        </Card>
      ) : !loaded ? (
        <Card>
          <p className="text-sm text-slate-500">Loading the duty roster...</p>
        </Card>
      ) : (
        <div className="space-y-4">
          {/* Duty types */}
          <Card>
            <h2 className="mb-3 font-semibold">Duty types</h2>
            {types.length === 0 ? (
              <div className="space-y-3">
                <p className="text-sm text-slate-500">
                  No duty types yet. Start with the standard list, or add
                  your own below.
                </p>
                {canManage && (
                  <button
                    className={btnCls}
                    disabled={anyBusy}
                    onClick={() => void seedTypes()}
                  >
                    {busy === "seed-types"
                      ? "Adding..."
                      : "Add standard duty types"}
                  </button>
                )}
              </div>
            ) : (
              <ul className="mb-3 space-y-2 text-sm">
                {types.map((t) => (
                  <li
                    key={t.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-mist px-3 py-2"
                  >
                    <span>
                      <strong>{t.name}</strong>
                      {t.default_start && (
                        <span className="text-slate-500">
                          {" "}
                          · usually {t.default_start.slice(0, 5)}
                          {t.default_end ? `-${t.default_end.slice(0, 5)}` : ""}
                        </span>
                      )}
                    </span>
                    {canManage && (
                      <button
                        className="font-semibold text-royal disabled:opacity-50"
                        disabled={anyBusy}
                        onClick={() => deleteType(t)}
                      >
                        Delete
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canManage && (
              <form onSubmit={addType} className="grid gap-3 sm:grid-cols-4">
                <div className="sm:col-span-2">
                  <label className={labelCls}>New duty type</label>
                  <input
                    className={inputCls}
                    value={typeName}
                    onChange={(e) => setTypeName(e.target.value)}
                    placeholder="e.g. Morning gate duty"
                  />
                </div>
                <div>
                  <label className={labelCls}>Default start</label>
                  <input
                    className={inputCls}
                    type="time"
                    value={typeStart}
                    onChange={(e) => setTypeStart(e.target.value)}
                  />
                </div>
                <div>
                  <label className={labelCls}>Default end</label>
                  <input
                    className={inputCls}
                    type="time"
                    value={typeEnd}
                    onChange={(e) => setTypeEnd(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-4">
                  <button className={btnCls} disabled={anyBusy}>
                    {busy === "add-type" ? "Adding..." : "Add duty type"}
                  </button>
                </div>
              </form>
            )}
          </Card>

          {canManage && (
            <div className="grid gap-4 lg:grid-cols-2">
              {/* Create assignment */}
              <Card>
                <h2 className="mb-3 font-semibold">Roster a duty</h2>
                <form onSubmit={createAssignment} className="space-y-3">
                  <SearchSelect
                    label="Duty type"
                    value={assignTypeId}
                    onChange={pickAssignType}
                    options={typeOptions}
                    placeholder="Pick a duty type"
                    required
                  />
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className={labelCls}>Date</label>
                      <input
                        className={inputCls}
                        type="date"
                        value={assignDate}
                        onChange={(e) => setAssignDate(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Start</label>
                      <input
                        className={inputCls}
                        type="time"
                        value={assignStart}
                        onChange={(e) => setAssignStart(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>End</label>
                      <input
                        className={inputCls}
                        type="time"
                        value={assignEnd}
                        onChange={(e) => setAssignEnd(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className={labelCls}>Location</label>
                      <input
                        className={inputCls}
                        value={assignLocation}
                        onChange={(e) => setAssignLocation(e.target.value)}
                        placeholder="e.g. Main gate"
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Repeat weekly (weeks)</label>
                      <input
                        className={inputCls}
                        type="number"
                        min={1}
                        max={12}
                        value={repeatWeeks}
                        onChange={(e) => setRepeatWeeks(e.target.value)}
                      />
                    </div>
                  </div>
                  <div>
                    <label className={labelCls}>Note (optional)</label>
                    <input
                      className={inputCls}
                      value={assignNote}
                      onChange={(e) => setAssignNote(e.target.value)}
                      placeholder="Anything the staff on duty should know"
                    />
                  </div>
                  <StaffPicker
                    label="Staff on duty"
                    teachers={teachers}
                    selected={assignStaff}
                    onChange={setAssignStaff}
                    disabled={anyBusy}
                  />
                  <button className={btnCls} disabled={anyBusy}>
                    {busy === "create-assignment"
                      ? "Saving..."
                      : "Save duty and notify staff"}
                  </button>
                </form>
              </Card>

              {/* Rotation helper */}
              <Card>
                <h2 className="mb-1 font-semibold">Rotation helper</h2>
                <p className="mb-3 text-sm text-slate-500">
                  Pick a pool of staff and share a weekly duty fairly
                  between them. Preview first - nothing is saved until
                  you confirm.
                </p>
                <div className="space-y-3">
                  <SearchSelect
                    label="Duty type"
                    value={rotTypeId}
                    onChange={(id) => {
                      setRotTypeId(id);
                      setRotPreview(null);
                    }}
                    options={typeOptions}
                    placeholder="Pick a duty type"
                    required
                  />
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className={labelCls}>Start date</label>
                      <input
                        className={inputCls}
                        type="date"
                        value={rotStart}
                        onChange={(e) => {
                          setRotStart(e.target.value);
                          setRotPreview(null);
                        }}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Weeks</label>
                      <input
                        className={inputCls}
                        type="number"
                        min={1}
                        max={26}
                        value={rotWeeks}
                        onChange={(e) => {
                          setRotWeeks(e.target.value);
                          setRotPreview(null);
                        }}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Staff per week</label>
                      <input
                        className={inputCls}
                        type="number"
                        min={1}
                        value={rotPerWeek}
                        onChange={(e) => {
                          setRotPerWeek(e.target.value);
                          setRotPreview(null);
                        }}
                      />
                    </div>
                  </div>
                  <div>
                    <label className={labelCls}>Location (optional)</label>
                    <input
                      className={inputCls}
                      value={rotLocation}
                      onChange={(e) => {
                        setRotLocation(e.target.value);
                        setRotPreview(null);
                      }}
                      placeholder="e.g. Main gate"
                    />
                  </div>
                  <StaffPicker
                    label="Staff pool"
                    teachers={teachers}
                    selected={rotStaff}
                    onChange={(ids) => {
                      setRotStaff(ids);
                      setRotPreview(null);
                    }}
                    disabled={anyBusy}
                  />
                  {!rotPreview ? (
                    <button
                      className={btnCls}
                      disabled={anyBusy}
                      onClick={buildPreview}
                    >
                      Preview rotation
                    </button>
                  ) : (
                    <div className="space-y-3">
                      <div className="overflow-x-auto rounded-lg border border-line">
                        <table className="w-full text-left text-sm">
                          <thead>
                            <tr className="bg-mist">
                              <th className="px-3 py-2 font-semibold">Week of</th>
                              <th className="px-3 py-2 font-semibold">On duty</th>
                            </tr>
                          </thead>
                          <tbody>
                            {rotPreview.map((r) => (
                              <tr key={r.date} className="border-t border-line">
                                <td className="whitespace-nowrap px-3 py-2">
                                  {dayLabel(r.date)}
                                </td>
                                <td className="px-3 py-2">
                                  {r.teacherIds.map(teacherName).join(", ")}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          className={btnCls}
                          disabled={anyBusy}
                          onClick={confirmRotation}
                        >
                          {busy === "confirm-rotation"
                            ? "Saving..."
                            : "Confirm rotation and notify staff"}
                        </button>
                        <button
                          className="rounded-lg border border-line px-4 py-2 text-sm font-semibold disabled:opacity-50"
                          disabled={anyBusy}
                          onClick={() => setRotPreview(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </Card>
            </div>
          )}

          {/* Pending swap requests */}
          {canManage && swaps.length > 0 && (
            <Card>
              <h2 className="mb-3 font-semibold">
                Swap requests waiting ({swaps.length})
              </h2>
              <ul className="space-y-2 text-sm">
                {swaps.map((swap) => {
                  const assignment = assignments.find(
                    (a) => a.id === swap.assignment_id,
                  );
                  return (
                    <li key={swap.id} className="rounded-lg bg-mist px-3 py-2">
                      <p>
                        <strong>{teacherName(swap.requester_teacher_id)}</strong>{" "}
                        asks to swap{" "}
                        <strong>
                          {assignment
                            ? `${typeNameOf(assignment.duty_type_id)} - ${dutyWhen(assignment)}`
                            : "a duty no longer on the roster"}
                        </strong>
                        {swap.target_teacher_id
                          ? ` with ${teacherName(swap.target_teacher_id)}`
                          : " (no replacement named)"}
                        .
                      </p>
                      {swap.reason && (
                        <p className="mt-1 text-slate-500">
                          Reason: {swap.reason}
                        </p>
                      )}
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button
                          className={btnCls}
                          disabled={anyBusy}
                          onClick={() => decideSwap(swap, true)}
                        >
                          {busy === `swap-${swap.id}` ? "Saving..." : "Approve"}
                        </button>
                        <button
                          className="rounded-lg border border-line px-4 py-2 text-sm font-semibold disabled:opacity-50"
                          disabled={anyBusy}
                          onClick={() => decideSwap(swap, false)}
                        >
                          Decline
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}

          {/* Week roster */}
          <Card>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">
                Roster - week of {dayLabel(weekStart)}
              </h2>
              <div className="flex gap-2">
                <button
                  className="rounded-lg border border-line px-3 py-1.5 text-sm font-semibold"
                  onClick={() => setWeekStart(addDays(weekStart, -7))}
                >
                  Previous week
                </button>
                <button
                  className="rounded-lg border border-line px-3 py-1.5 text-sm font-semibold"
                  onClick={() => setWeekStart(mondayOf(todayIso()))}
                >
                  This week
                </button>
                <button
                  className="rounded-lg border border-line px-3 py-1.5 text-sm font-semibold"
                  onClick={() => setWeekStart(addDays(weekStart, 7))}
                >
                  Next week
                </button>
              </div>
            </div>
            <div className="space-y-4">
              {weekDays.map((day) => {
                const dayAssignments = assignments
                  .filter((a) => a.duty_date === day)
                  .sort((a, b) =>
                    (a.start_time ?? "").localeCompare(b.start_time ?? ""),
                  );
                return (
                  <div key={day}>
                    <h3
                      className={`mb-1.5 text-sm font-semibold ${
                        day === todayIso() ? "text-royal" : ""
                      }`}
                    >
                      {dayLabel(day)}
                      {day === todayIso() ? " (today)" : ""}
                    </h3>
                    {dayAssignments.length === 0 ? (
                      <p className="text-sm text-slate-400">No duties.</p>
                    ) : (
                      <ul className="space-y-2 text-sm">
                        {dayAssignments.map((a) => {
                          const rows = staffOf(a.id);
                          return (
                            <li
                              key={a.id}
                              className="rounded-lg bg-mist px-3 py-2"
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div>
                                  <strong>{typeNameOf(a.duty_type_id)}</strong>{" "}
                                  <span className="text-slate-500">
                                    {timeLabel(a)}
                                    {a.location ? ` · ${a.location}` : ""}
                                  </span>
                                  {a.note && (
                                    <span className="block text-xs text-slate-500">
                                      {a.note}
                                    </span>
                                  )}
                                </div>
                                {canManage && editingId !== a.id && (
                                  <div className="flex gap-3">
                                    <button
                                      className="font-semibold text-royal disabled:opacity-50"
                                      disabled={anyBusy}
                                      onClick={() => startEdit(a)}
                                    >
                                      Edit
                                    </button>
                                    <button
                                      className="font-semibold text-royal disabled:opacity-50"
                                      disabled={anyBusy}
                                      onClick={() => deleteAssignment(a)}
                                    >
                                      Delete
                                    </button>
                                  </div>
                                )}
                              </div>
                              {rows.length === 0 ? (
                                <p className="mt-1 text-slate-500">
                                  No staff on this duty yet.
                                </p>
                              ) : (
                                <ul className="mt-1.5 flex flex-wrap gap-1.5">
                                  {rows.map((r) => (
                                    <li
                                      key={r.id}
                                      className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-xs font-medium"
                                    >
                                      {teacherName(r.teacher_id)}
                                      <span
                                        className={`rounded-full px-1.5 py-0.5 font-semibold ${
                                          r.acked_at
                                            ? "bg-green-100 text-green-700"
                                            : "bg-amber-100 text-amber-800"
                                        }`}
                                      >
                                        {r.acked_at ? "Seen" : "Not seen"}
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                              )}
                              {canManage && editingId === a.id && (
                                <div className="mt-3 space-y-3 rounded-lg bg-white p-3">
                                  <div className="grid grid-cols-3 gap-3">
                                    <div>
                                      <label className={labelCls}>Date</label>
                                      <input
                                        className={inputCls}
                                        type="date"
                                        value={editDate}
                                        onChange={(e) =>
                                          setEditDate(e.target.value)
                                        }
                                      />
                                    </div>
                                    <div>
                                      <label className={labelCls}>Start</label>
                                      <input
                                        className={inputCls}
                                        type="time"
                                        value={editStart}
                                        onChange={(e) =>
                                          setEditStart(e.target.value)
                                        }
                                      />
                                    </div>
                                    <div>
                                      <label className={labelCls}>End</label>
                                      <input
                                        className={inputCls}
                                        type="time"
                                        value={editEnd}
                                        onChange={(e) =>
                                          setEditEnd(e.target.value)
                                        }
                                      />
                                    </div>
                                  </div>
                                  <div className="grid gap-3 sm:grid-cols-2">
                                    <div>
                                      <label className={labelCls}>
                                        Location
                                      </label>
                                      <input
                                        className={inputCls}
                                        value={editLocation}
                                        onChange={(e) =>
                                          setEditLocation(e.target.value)
                                        }
                                      />
                                    </div>
                                    <div>
                                      <label className={labelCls}>
                                        Note (optional)
                                      </label>
                                      <input
                                        className={inputCls}
                                        value={editNote}
                                        onChange={(e) =>
                                          setEditNote(e.target.value)
                                        }
                                      />
                                    </div>
                                  </div>
                                  <StaffPicker
                                    label="Staff on duty"
                                    teachers={teachers}
                                    selected={editStaff}
                                    onChange={setEditStaff}
                                    disabled={anyBusy}
                                  />
                                  <div className="flex flex-wrap gap-2">
                                    <button
                                      className={btnCls}
                                      disabled={anyBusy}
                                      onClick={() => saveEdit(a)}
                                    >
                                      {busy === `edit-${a.id}`
                                        ? "Saving..."
                                        : "Save changes"}
                                    </button>
                                    <button
                                      className="rounded-lg border border-line px-4 py-2 text-sm font-semibold disabled:opacity-50"
                                      disabled={anyBusy}
                                      onClick={() => setEditingId(null)}
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
