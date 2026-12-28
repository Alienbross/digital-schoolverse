"use client";

// Teacher timetable: my lessons grid + set/edit my own lessons only.
// RLS (0055) enforces teacher_id = my own record on write; clash
// indexes stop double-booking. Changes notify the class.

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import {
  btnCls, Card, inputCls, labelCls, SearchSelect, Toast,
} from "@/components/ui";
import {
  DAY_NAMES, fetchPeriods, fetchSaturday, fetchSlots, findClash,
  fmtTime, notifyTimetableChange, type TimetablePeriod,
  type TimetableSlot,
} from "@/lib/timetable";

export default function TeacherTimetable({
  schoolId,
  teacherId,
  classNames,
  subjectNames,
}: {
  schoolId: string;
  teacherId: string | null;
  classNames: Record<string, string>;
  subjectNames: Record<string, string>;
}) {
  const { profile } = useAuth();
  const [periods, setPeriods] = useState<TimetablePeriod[]>([]);
  const [slots, setSlots] = useState<TimetableSlot[]>([]);
  const [saturday, setSaturday] = useState(false);
  const [msg, setMsg] = useState<{ text: string; kind: "success" | "error" } | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    id: "" as string,
    class_id: "",
    subject_id: "",
    day_of_week: "1",
    period: "1",
    room: "",
  });

  const load = useCallback(async () => {
    if (!schoolId) return;
    const [p, s, sat] = await Promise.all([
      fetchPeriods(schoolId), fetchSlots(schoolId), fetchSaturday(schoolId),
    ]);
    setPeriods(p);
    setSlots(s);
    setSaturday(sat);
  }, [schoolId]);

  useEffect(() => { void load(); }, [load]);

  if (!teacherId) {
    return (
      <Card>
        <p className="text-sm text-slate-500">
          Your teacher record is not linked yet, so your timetable cannot
          be shown. Ask the school admin to link your account.
        </p>
      </Card>
    );
  }

  const days = saturday ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5];
  const periodNums = periods.length
    ? periods.map((p) => p.period)
    : [...new Set(slots.map((s) => s.period))].sort((a, b) => a - b);
  const mine = slots.filter((s) => s.teacher_id === teacherId);

  async function save() {
    if (!form.class_id) {
      setMsg({ text: "Pick a class first.", kind: "error" });
      return;
    }
    const candidate = {
      id: form.id || null,
      class_id: form.class_id,
      day_of_week: Number(form.day_of_week),
      period: Number(form.period),
      teacher_id: teacherId,
      room: form.room.trim() || null,
    };
    const clash = findClash(slots, candidate);
    if (clash) {
      const where = `${DAY_NAMES[clash.slot.day_of_week - 1]} period ${clash.slot.period}`;
      setMsg({
        text:
          clash.kind === "teacher"
            ? `Clash: you already teach ${classNames[clash.slot.class_id] ?? "another class"} on ${where}.`
            : clash.kind === "class"
              ? `Clash: ${classNames[form.class_id] ?? "That class"} already has a lesson on ${where}.`
              : `Clash: room ${form.room} is already used on ${where}.`,
        kind: "error",
      });
      return;
    }
    setBusy(true);
    const period = periods.find((p) => p.period === candidate.period);
    const row = {
      school_id: schoolId,
      class_id: form.class_id,
      day_of_week: candidate.day_of_week,
      period: candidate.period,
      subject_id: form.subject_id || null,
      teacher_id: teacherId,
      room: candidate.room,
      start_time: period?.start_time ?? null,
      end_time: period?.end_time ?? null,
      slot_type: "Lesson",
    };
    let error: { message: string } | null = null;
    if (form.id) {
      ({ error } = await supabase.from("timetable_slots").update(row).eq("id", form.id));
    } else {
      ({ error } = await supabase.from("timetable_slots").insert(row));
    }
    if (error && /slot_type|label/.test(error.message)) {
      const { slot_type: _drop, ...rest } = row;
      void _drop;
      if (form.id) {
        ({ error } = await supabase.from("timetable_slots").update(rest).eq("id", form.id));
      } else {
        ({ error } = await supabase.from("timetable_slots").insert(rest));
      }
    }
    setBusy(false);
    if (error) {
      setMsg({ text: `Could not save: ${error.message}`, kind: "error" });
      return;
    }
    setMsg({ text: "Lesson saved on the timetable.", kind: "success" });
    void notifyTimetableChange({
      schoolId,
      classId: form.class_id,
      className: classNames[form.class_id] ?? "",
      teacherId: null,
      actorProfileId: profile?.id ?? null,
      title: "Timetable updated",
      body: `${classNames[form.class_id] ?? "Your class"}: ${form.subject_id ? subjectNames[form.subject_id] ?? "Lesson" : "Lesson"} on ${DAY_NAMES[candidate.day_of_week - 1]} period ${candidate.period}.`,
    });
    setForm({ id: "", class_id: "", subject_id: "", day_of_week: "1", period: "1", room: "" });
    void load();
  }

  async function remove(slot: TimetableSlot) {
    if (!window.confirm("Remove this lesson from the timetable?")) return;
    setBusy(true);
    const { error } = await supabase.from("timetable_slots").delete().eq("id", slot.id);
    setBusy(false);
    if (error) {
      setMsg({ text: `Could not remove: ${error.message}`, kind: "error" });
      return;
    }
    setMsg({ text: "Lesson removed.", kind: "success" });
    void notifyTimetableChange({
      schoolId,
      classId: slot.class_id,
      className: classNames[slot.class_id] ?? "",
      teacherId: null,
      actorProfileId: profile?.id ?? null,
      title: "Timetable updated",
      body: `${classNames[slot.class_id] ?? "Your class"}: lesson on ${DAY_NAMES[slot.day_of_week - 1]} period ${slot.period} was removed.`,
    });
    void load();
  }

  return (
    <div className="space-y-4">
      <Toast message={msg?.text ?? null} kind={msg?.kind} onDismiss={() => setMsg(null)} />
      <Card>
        <h3 className="mb-2 font-semibold">My timetable</h3>
        {periodNums.length === 0 ? (
          <p className="text-sm text-slate-500">
            No periods set yet. The school admin sets periods in the
            Timetable builder, then you can add your lessons here.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="bg-mist text-left">
                  <th className="border border-line px-2 py-2">Period</th>
                  {days.map((d) => (
                    <th key={d} className="border border-line px-2 py-2">{DAY_NAMES[d - 1]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {periodNums.map((p) => {
                  const per = periods.find((x) => x.period === p);
                  return (
                    <tr key={p}>
                      <td className="border border-line px-2 py-2 font-semibold">
                        {per?.name || `Period ${p}`}
                        <span className="block text-xs font-normal text-slate-500">
                          {fmtTime(per?.start_time ?? null)}
                          {per?.end_time ? `-${fmtTime(per.end_time)}` : ""}
                        </span>
                      </td>
                      {days.map((day) => {
                        const slot = mine.find(
                          (s) => s.day_of_week === day && s.period === p,
                        );
                        return (
                          <td key={day} className="border border-line px-2 py-2 align-top">
                            {slot ? (
                              <>
                                <strong>
                                  {slot.subject_id
                                    ? subjectNames[slot.subject_id] ?? "Lesson"
                                    : slot.label ?? "Lesson"}
                                </strong>
                                <span className="block text-xs text-slate-500">
                                  {classNames[slot.class_id] ?? ""}
                                  {slot.room ? ` - ${slot.room}` : ""}
                                </span>
                                <span className="mt-1 flex gap-2 text-xs">
                                  <button
                                    type="button"
                                    className="underline"
                                    onClick={() =>
                                      setForm({
                                        id: slot.id,
                                        class_id: slot.class_id,
                                        subject_id: slot.subject_id ?? "",
                                        day_of_week: String(slot.day_of_week),
                                        period: String(slot.period),
                                        room: slot.room ?? "",
                                      })
                                    }
                                  >
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    className="underline"
                                    disabled={busy}
                                    onClick={() => void remove(slot)}
                                  >
                                    Remove
                                  </button>
                                </span>
                              </>
                            ) : (
                              "-"
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <h3 className="mb-3 font-semibold">
          {form.id ? "Edit my lesson" : "Add my lesson"}
        </h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className={labelCls}>Class</label>
            <SearchSelect
              value={form.class_id}
              onChange={(v) => setForm({ ...form, class_id: v })}
              options={Object.entries(classNames).map(([value, label]) => ({ value, label }))}
              placeholder="Pick a class"
            />
          </div>
          <div>
            <label className={labelCls}>Subject</label>
            <SearchSelect
              value={form.subject_id}
              onChange={(v) => setForm({ ...form, subject_id: v })}
              options={Object.entries(subjectNames).map(([value, label]) => ({ value, label }))}
              placeholder="Pick a subject"
            />
          </div>
          <div>
            <label className={labelCls}>Day</label>
            <select
              className={inputCls}
              value={form.day_of_week}
              onChange={(e) => setForm({ ...form, day_of_week: e.target.value })}
            >
              {days.map((d) => (
                <option key={d} value={d}>{DAY_NAMES[d - 1]}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Period</label>
            <select
              className={inputCls}
              value={form.period}
              onChange={(e) => setForm({ ...form, period: e.target.value })}
            >
              {(periodNums.length ? periodNums : [1, 2, 3, 4, 5, 6, 7, 8]).map((p) => (
                <option key={p} value={p}>
                  {periods.find((x) => x.period === p)?.name || `Period ${p}`}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Room (optional)</label>
            <input
              className={inputCls}
              value={form.room}
              onChange={(e) => setForm({ ...form, room: e.target.value })}
              placeholder="e.g. Room 4"
            />
          </div>
        </div>
        <div className="mt-4 flex gap-2">
          <button type="button" className={btnCls} disabled={busy} onClick={() => void save()}>
            {busy ? "Saving..." : form.id ? "Save lesson" : "Add lesson"}
          </button>
          {form.id && (
            <button
              type="button"
              className={btnCls}
              onClick={() =>
                setForm({ id: "", class_id: "", subject_id: "", day_of_week: "1", period: "1", room: "" })
              }
            >
              Cancel edit
            </button>
          )}
        </div>
        <p className="mt-2 text-xs text-slate-500">
          You can only set your own lessons. The class sees the change at
          once and gets a notification.
        </p>
      </Card>
    </div>
  );
}
