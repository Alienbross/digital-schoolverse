// Extra lessons (migration 0037).
//
// A teacher sets the times they are free to take a lesson (subject,
// day, time). Parents see the open lessons and enrol their child
// from the enrol lesson module. Free by default - no payment is
// taken anywhere.
//
// Modes: "teacher" (offer + manage my lessons), "parent" (see open
// lessons + enrol), "admin" (see everything).

"use client";

import { useEffect, useRef, useState } from "react";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { WEEKDAYS } from "@/lib/roles";
import { btnCls, Card, ConfigBanner, inputCls, labelCls, PageHeader } from "@/components/ui";

export type ExtraLesson = {
  id: string;
  school_id: string;
  teacher_id: string;
  subject_id: string | null;
  day_of_week: string;
  start_time: string;
  end_time: string;
  status: string;
  created_at: string;
};

export type ExtraLessonEnrolment = {
  id: string;
  lesson_id: string;
  school_id: string;
  student_id: string;
  parent_id: string;
  status: string;
  created_at: string;
};

export default function ExtraLessons({
  schoolId,
  teacherId,
  parentId,
  childOptions,
  mode,
}: {
  schoolId: string;
  teacherId?: string | null;
  parentId?: string | null;
  childOptions?: { id: string; label: string }[];
  mode: "teacher" | "parent" | "admin";
}) {
  const { profile } = useAuth();
  const [lessons, setLessons] = useState<ExtraLesson[]>([]);
  const [enrolments, setEnrolments] = useState<ExtraLessonEnrolment[]>([]);
  const [subjects, setSubjects] = useState<{ id: string; name: string }[]>([]);
  const [teachers, setTeachers] = useState<{ id: string; first_name: string; last_name: string }[]>([]);
  const [students, setStudents] = useState<{ id: string; first_name: string; last_name: string }[]>([]);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  // Ref guard as well as the busy state: a fast double tap can fire
  // twice before React re-renders the disabled button.
  const busyRef = useRef(false);
  // New lesson form (teacher).
  const [subjectId, setSubjectId] = useState("");
  const [day, setDay] = useState("Monday");
  const [startTime, setStartTime] = useState("15:00");
  const [endTime, setEndTime] = useState("16:00");
  // Enrol form (parent): one child picker per lesson.
  const [enrolChild, setEnrolChild] = useState<Record<string, string>>({});

  const load = async () => {
    if (!schoolId) return;
    const { data: l } = await supabase
      .from("extra_lessons")
      .select("*")
      .eq("school_id", schoolId)
      .order("day_of_week")
      .order("start_time");
    setLessons((l as ExtraLesson[] | null) ?? []);
    const { data: e } = await supabase
      .from("extra_lesson_enrolments")
      .select("*")
      .eq("school_id", schoolId)
      .order("created_at", { ascending: false });
    setEnrolments((e as ExtraLessonEnrolment[] | null) ?? []);
    const { data: s } = await supabase
      .from("subjects")
      .select("id, name")
      .eq("school_id", schoolId)
      .order("name");
    setSubjects((s as typeof subjects | null) ?? []);
    // Teacher and pupil names come from the school_people RPC
    // (migration 0040): direct client reads of teachers / students
    // can be blocked by RLS and render as "A teacher" / "A pupil",
    // so names are resolved server-side for our school.
    const { data: people } = await supabase.rpc("school_people", { p_school_id: schoolId });
    const p = (people as {
      teachers?: typeof teachers;
      students?: typeof students;
    } | null) ?? {};
    setTeachers(p.teachers ?? []);
    setStudents(p.students ?? []);
  };

  useEffect(() => {
    if (isSupabaseConfigured) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schoolId]);

  const subjectName = (id: string | null) =>
    subjects.find((s) => s.id === id)?.name ?? "General";
  const teacherName = (id: string) => {
    const t = teachers.find((x) => x.id === id);
    return t ? `${t.first_name} ${t.last_name}` : "A teacher";
  };
  const studentName = (id: string) => {
    const s = students.find((x) => x.id === id);
    return s ? `${s.first_name} ${s.last_name}` : "A pupil";
  };
  const dayOrder = (d: string) => WEEKDAYS.indexOf(d);
  const shown = [...lessons].sort(
    (a, b) => dayOrder(a.day_of_week) - dayOrder(b.day_of_week) || a.start_time.localeCompare(b.start_time),
  );
  const myLessons = teacherId ? shown.filter((l) => l.teacher_id === teacherId) : [];
  const myEnrolments = parentId
    ? enrolments.filter((e) => e.parent_id === parentId && e.status === "Enrolled")
    : [];

  const offerLesson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;
    if (!teacherId) {
      setMsg("Your login is not linked to a teacher record yet - ask the school admin to link it.");
      return;
    }
    if (endTime <= startTime) {
      setMsg("The end time must be after the start time.");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    const { error } = await supabase.from("extra_lessons").insert({
      school_id: schoolId,
      teacher_id: teacherId,
      subject_id: subjectId || null,
      day_of_week: day,
      start_time: startTime,
      end_time: endTime,
      status: "Open",
    });
    setMsg(error ? `Could not offer the lesson: ${error.message}` : "Lesson offered - parents can now see it and enrol their child.");
    busyRef.current = false;
    setBusy(false);
    if (!error) {
      // Reset the form so the same lesson is not offered twice by
      // tapping again, and the next offer starts clean.
      setSubjectId("");
      setDay("Monday");
      setStartTime("15:00");
      setEndTime("16:00");
      load();
    }
  };

  const closeLesson = async (lesson: ExtraLesson) => {
    const { error } = await supabase
      .from("extra_lessons")
      .update({ status: "Closed" })
      .eq("id", lesson.id);
    setMsg(error ? `Could not close: ${error.message}` : "Lesson closed - no more enrolments.");
    if (!error) load();
  };

  const reopenLesson = async (lesson: ExtraLesson) => {
    const { error } = await supabase
      .from("extra_lessons")
      .update({ status: "Open" })
      .eq("id", lesson.id);
    setMsg(error ? `Could not reopen: ${error.message}` : "Lesson open again.");
    if (!error) load();
  };

  const enrol = async (lesson: ExtraLesson) => {
    if (busyRef.current) return;
    const childId = enrolChild[lesson.id];
    if (!parentId || !childId) {
      setMsg("Pick which child to enrol first.");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    const { error } = await supabase.from("extra_lesson_enrolments").upsert(
      {
        lesson_id: lesson.id,
        school_id: schoolId,
        student_id: childId,
        parent_id: parentId,
        status: "Enrolled",
      },
      { onConflict: "lesson_id,student_id" },
    );
    setMsg(
      error
        ? `Could not enrol: ${error.message}`
        : `${studentName(childId)} enrolled for ${subjectName(lesson.subject_id)} on ${lesson.day_of_week} - free, no payment.`,
    );
    busyRef.current = false;
    setBusy(false);
    if (!error) {
      setEnrolChild((prev) => ({ ...prev, [lesson.id]: "" }));
      load();
    }
  };

  const cancelEnrolment = async (enrolment: ExtraLessonEnrolment) => {
    const { error } = await supabase
      .from("extra_lesson_enrolments")
      .update({ status: "Cancelled" })
      .eq("id", enrolment.id);
    setMsg(error ? `Could not cancel: ${error.message}` : "Enrolment cancelled.");
    if (!error) load();
  };

  const lessonCard = (lesson: ExtraLesson) => {
    const enrolled = enrolments.filter((e) => e.lesson_id === lesson.id && e.status === "Enrolled");
    return (
      <li key={lesson.id} className="rounded-lg bg-mist px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong>
            {subjectName(lesson.subject_id)} - {lesson.day_of_week} {lesson.start_time.slice(0, 5)} to {lesson.end_time.slice(0, 5)}
          </strong>
          <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${lesson.status === "Open" ? "bg-green-100 text-green-700" : "bg-slate-200 text-slate-600"}`}>
            {lesson.status}
          </span>
        </div>
        <p className="mt-1 text-sm text-slate-500">
          Teacher: {teacherName(lesson.teacher_id)} · Free · {enrolled.length} pupil{enrolled.length === 1 ? "" : "s"} enrolled
        </p>
        {mode === "parent" && lesson.status === "Open" && (
          <div className="mt-2 flex flex-wrap gap-2">
            <select
              className={inputCls}
              style={{ maxWidth: 260 }}
              value={enrolChild[lesson.id] ?? ""}
              onChange={(e) => setEnrolChild((prev) => ({ ...prev, [lesson.id]: e.target.value }))}
            >
              <option value="">- Enrol which child? -</option>
              {(childOptions ?? []).map((c) => (
                <option key={c.id} value={c.id} disabled={enrolled.some((x) => x.student_id === c.id)}>
                  {c.label}
                  {enrolled.some((x) => x.student_id === c.id) ? " (already enrolled)" : ""}
                </option>
              ))}
            </select>
            <button className={btnCls} disabled={busy} onClick={() => enrol(lesson)}>
              Enrol lesson
            </button>
          </div>
        )}
        {(mode === "teacher" || mode === "admin") && (
          <div className="mt-2">
            {enrolled.length === 0 ? (
              <p className="text-sm text-slate-500">No pupils enrolled yet.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {enrolled.map((e) => (
                  <li key={e.id} className="flex items-center justify-between rounded-lg bg-white px-3 py-1.5">
                    <span>{studentName(e.student_id)}</span>
                    {(mode === "admin" || mode === "teacher") && (
                      <button className="font-semibold text-royal" onClick={() => cancelEnrolment(e)}>
                        Cancel
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {mode === "teacher" && lesson.teacher_id === teacherId && (
              <div className="mt-2">
                {lesson.status === "Open" ? (
                  <button className="font-semibold text-royal text-sm" onClick={() => closeLesson(lesson)}>
                    Close this lesson
                  </button>
                ) : (
                  <button className="font-semibold text-royal text-sm" onClick={() => reopenLesson(lesson)}>
                    Reopen this lesson
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </li>
    );
  };

  return (
    <div>
      <ConfigBanner />
      <PageHeader
        title="Extra lessons"
        sub={
          mode === "teacher"
            ? "Set the times you are free to take a lesson - parents see them and enrol their child. Free, no payment."
            : mode === "parent"
              ? "Extra lessons the school's teachers are offering. Pick a lesson and enrol your child - free, no payment."
              : "Every extra lesson teachers are offering, and who is enrolled."
        }
      />
      {msg && <p className="mb-4 text-sm font-medium text-royal">{msg}</p>}

      {mode === "teacher" && (
        <Card>
          <h2 className="mb-1 font-semibold">Offer a lesson time</h2>
          <p className="mb-3 text-sm text-slate-500">
            Set a subject, a day and a time you are free. Parents see open
            lessons and enrol their child.
          </p>
          {!teacherId ? (
            <p className="text-sm text-slate-500">
              Your login is not linked to a teacher record yet - ask the school admin to link it (via an invite), then sign in again.
            </p>
          ) : (
            <form onSubmit={offerLesson} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className={labelCls}>Subject</label>
                  <select className={inputCls} value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
                    <option value="">- General -</option>
                    {subjects.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Day</label>
                  <select className={inputCls} value={day} onChange={(e) => setDay(e.target.value)}>
                    {WEEKDAYS.map((d) => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Start time</label>
                  <input className={inputCls} type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
                </div>
                <div>
                  <label className={labelCls}>End time</label>
                  <input className={inputCls} type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} />
                </div>
              </div>
              <button className={btnCls} disabled={busy}>Offer this lesson time</button>
            </form>
          )}
        </Card>
      )}

      {mode === "parent" && myEnrolments.length > 0 && (
        <Card>
          <h2 className="mb-3 font-semibold">My children's enrolments</h2>
          <ul className="space-y-2 text-sm">
            {myEnrolments.map((e) => {
              const lesson = lessons.find((l) => l.id === e.lesson_id);
              if (!lesson) return null;
              return (
                <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-mist px-3 py-2">
                  <span>
                    <strong>{studentName(e.student_id)}</strong> - {subjectName(lesson.subject_id)} · {lesson.day_of_week} {lesson.start_time.slice(0, 5)} to {lesson.end_time.slice(0, 5)} · {teacherName(lesson.teacher_id)}
                  </span>
                  <button className="font-semibold text-royal" onClick={() => cancelEnrolment(e)}>
                    Cancel enrolment
                  </button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      <Card>
        <h2 className="mb-3 font-semibold">
          {mode === "teacher" ? "My lesson times" : mode === "parent" ? "Available lessons" : "All lessons"}
        </h2>
        {(mode === "teacher" ? myLessons : shown).length === 0 ? (
          <p className="text-sm text-slate-500">
            {mode === "teacher"
              ? "You have not offered any lesson times yet - use the form above."
              : mode === "parent"
                ? "No extra lessons are available right now."
                : "No extra lessons offered yet."}
          </p>
        ) : (
          <ul className="space-y-2 text-sm">
            {(mode === "teacher" ? myLessons : shown).map(lessonCard)}
          </ul>
        )}
      </Card>
      <p className="mt-3 text-xs text-slate-400">
        Signed in as {profile?.role.replace("_", " ") ?? "user"}.
      </p>
    </div>
  );
}
