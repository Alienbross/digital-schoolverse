// Records centre (migration 0035).
//
// A records / export view over data already in the portal - not a
// second database. One section per record type, each with its own
// "Download CSV" button. Admin and owner only; teachers, students
// and parents do not see this page (it is not in their nav).

"use client";

import { useEffect, useState } from "react";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { useAuth, useCanManage } from "@/lib/auth";
import { btnCls, Card, ConfigBanner, PageHeader } from "@/components/ui";

type Row = Record<string, unknown>;

type Section = {
  id: string;
  title: string;
  blurb: string;
  file: string;
  columns: string[];
  rows: Row[];
};

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(columns: string[], rows: Row[]): string {
  const head = columns.map(csvCell).join(",");
  const lines = rows.map((r) => columns.map((c) => csvCell(r[c])).join(","));
  return [head, ...lines].join("\n");
}

function downloadCsv(file: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = file;
  a.click();
  URL.revokeObjectURL(url);
}

export default function RecordsCentre() {
  const { schoolId, loading: authLoading } = useAuth();
  const canManage = useCanManage();
  const [sections, setSections] = useState<Section[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    if (!isSupabaseConfigured || authLoading || !schoolId) {
      if (!authLoading) setLoading(false);
      return;
    }
    (async () => {
      setLoading(true);
      const [
        schoolRes,
        studentsRes,
        teachersRes,
        parentsRes,
        classesRes,
        attendanceRes,
        scoresRes,
        sickbayRes,
        summariesRes,
        homeworkRes,
        biosRes,
      ] = await Promise.all([
        supabase.from("schools").select("name, slug, motto, email, phone, address, plan, status, created_at").eq("id", schoolId).maybeSingle(),
        supabase.from("students").select("id, admission_no, first_name, last_name, gender, date_of_birth, student_type, is_transfer, transfer_previous_school, transfer_reason, class_id, created_at").eq("school_id", schoolId).order("last_name"),
        supabase.from("teachers").select("first_name, last_name, email, phone, role, can_approve_parents").eq("school_id", schoolId).order("last_name"),
        supabase.from("parents").select("first_name, last_name, phone, email").eq("school_id", schoolId).order("last_name"),
        supabase.from("classes").select("id, name, stage, arm, capacity").eq("school_id", schoolId).order("name"),
        supabase.from("attendance_records").select("record_date, status, reason, student_id, term_id").eq("school_id", schoolId).order("record_date", { ascending: false }).limit(2000),
        supabase.from("score_records").select("test_score, assignment_score, exam_score, student_id, subject_id, term_id").eq("school_id", schoolId).limit(2000),
        supabase.from("sickbay_events").select("kind, note, recorded_at, student_id").eq("school_id", schoolId).order("recorded_at", { ascending: false }).limit(1000),
        supabase.from("weekly_summaries").select("week_start, summary_text, school_note, status, student_id").eq("school_id", schoolId).order("week_start", { ascending: false }).limit(1000),
        supabase.from("homework_assignments").select("title, due_date, status, class_id, subject_id, term_id").eq("school_id", schoolId).order("due_date", { ascending: false }).limit(1000),
        supabase.from("student_bios").select("club, interest, sport, ambition, favourite_colour, student_id").eq("school_id", schoolId).limit(1000),
      ]);
      const firstError = [schoolRes, studentsRes, teachersRes, parentsRes, classesRes, attendanceRes, scoresRes, sickbayRes, summariesRes, homeworkRes, biosRes].find((r) => r.error);
      if (firstError?.error) setMsg(`Could not load records: ${firstError.error.message}`);
      const className = (id: unknown) =>
        ((classesRes.data as Row[] | null) ?? []).find((c) => c.id === id)?.name ?? "";
      const studentName = (id: unknown) => {
        const s = ((studentsRes.data as Row[] | null) ?? []).find((x) => x.id === id);
        return s ? `${s.first_name} ${s.last_name}` : "";
      };
      const built: Section[] = [
        {
          id: "school", title: "School profile", blurb: "The school's own profile, as set under School Setup.",
          file: "school-profile.csv",
          columns: ["name", "slug", "motto", "email", "phone", "address", "plan", "status", "created_at"],
          rows: schoolRes.data ? [schoolRes.data as Row] : [],
        },
        {
          id: "students", title: "Students", blurb: "Every pupil, with class, pupil type and transfer mark.",
          file: "students.csv",
          columns: ["admission_no", "first_name", "last_name", "gender", "date_of_birth", "student_type", "is_transfer", "transfer_previous_school", "transfer_reason", "class_id", "created_at"],
          rows: ((studentsRes.data as Row[] | null) ?? []).map((r) => ({ ...r, class_id: className(r.class_id) })),
        },
        {
          id: "teachers", title: "Teachers and staff", blurb: "Every teacher and staff member on record.",
          file: "teachers.csv",
          columns: ["first_name", "last_name", "email", "phone", "role", "can_approve_parents"],
          rows: (teachersRes.data as Row[] | null) ?? [],
        },
        {
          id: "parents", title: "Parents", blurb: "Every parent on record.",
          file: "parents.csv",
          columns: ["first_name", "last_name", "phone", "email"],
          rows: (parentsRes.data as Row[] | null) ?? [],
        },
        {
          id: "classes", title: "Classes", blurb: "Every class and arm.",
          file: "classes.csv",
          columns: ["name", "stage", "arm", "capacity"],
          rows: (classesRes.data as Row[] | null) ?? [],
        },
        {
          id: "attendance", title: "Attendance", blurb: "In-class activity: the attendance register.",
          file: "attendance.csv",
          columns: ["record_date", "student", "status", "reason"],
          rows: ((attendanceRes.data as Row[] | null) ?? []).map((r) => ({ record_date: r.record_date, student: studentName(r.student_id), status: r.status, reason: r.reason ?? "" })),
        },
        {
          id: "scores", title: "Scores and results", blurb: "In-class activity: test, assignment and exam scores.",
          file: "scores.csv",
          columns: ["student", "test_score", "assignment_score", "exam_score"],
          rows: ((scoresRes.data as Row[] | null) ?? []).map((r) => ({ student: studentName(r.student_id), test_score: r.test_score, assignment_score: r.assignment_score, exam_score: r.exam_score })),
        },
        {
          id: "homework", title: "Homework", blurb: "In-class activity: homework set for each class.",
          file: "homework.csv",
          columns: ["title", "class", "due_date", "status"],
          rows: ((homeworkRes.data as Row[] | null) ?? []).map((r) => ({ title: r.title, class: className(r.class_id), due_date: r.due_date, status: r.status })),
        },
        {
          id: "sickbay", title: "Sickbay events", blurb: "Sickbay visits, children sent home and emergencies.",
          file: "sickbay-events.csv",
          columns: ["recorded_at", "student", "kind", "note"],
          rows: ((sickbayRes.data as Row[] | null) ?? []).map((r) => ({ recorded_at: r.recorded_at, student: studentName(r.student_id), kind: r.kind, note: r.note ?? "" })),
        },
        {
          id: "summaries", title: "Weekly summaries", blurb: "Weekly summaries shared with parents.",
          file: "weekly-summaries.csv",
          columns: ["week_start", "student", "summary_text", "school_note", "status"],
          rows: ((summariesRes.data as Row[] | null) ?? []).map((r) => ({ week_start: r.week_start, student: studentName(r.student_id), summary_text: r.summary_text, school_note: r.school_note ?? "", status: r.status })),
        },
        {
          id: "bios", title: "Out-of-class activities", blurb: "Pupils' own bios: club, interest, sport, ambition and favourite colour.",
          file: "out-of-class-activities.csv",
          columns: ["student", "club", "interest", "sport", "ambition", "favourite_colour"],
          rows: ((biosRes.data as Row[] | null) ?? []).map((r) => ({ student: studentName(r.student_id), club: r.club ?? "", interest: r.interest ?? "", sport: r.sport ?? "", ambition: r.ambition ?? "", favourite_colour: r.favourite_colour ?? "" })),
        },
      ];
      setSections(built);
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, schoolId]);

  if (!canManage) {
    return (
      <div>
        <ConfigBanner />
        <PageHeader title="Records centre" sub="School records, kept and downloadable." />
        <Card><p className="text-sm text-slate-500">The Records centre is for the school admin and the platform owner.</p></Card>
      </div>
    );
  }

  return (
    <div>
      <ConfigBanner />
      <PageHeader title="Records centre" sub="School records, kept in one place and downloadable as CSV - one file per record type." />
      {msg && <p className="mb-4 text-sm font-medium text-royal">{msg}</p>}
      {loading ? (
        <p className="text-sm text-slate-500">Loading records…</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {sections.map((s) => (
            <Card key={s.id}>
              <h2 className="font-semibold">{s.title}</h2>
              <p className="mt-1 text-sm text-slate-500">{s.blurb}</p>
              <p className="mt-2 text-sm">
                <strong>{s.rows.length}</strong> record{s.rows.length === 1 ? "" : "s"}
              </p>
              <button
                className={`${btnCls} mt-3`}
                disabled={s.rows.length === 0}
                onClick={() => downloadCsv(s.file, toCsv(s.columns, s.rows))}
              >
                Download CSV{s.rows.length === 0 ? " - nothing to download" : ""}
              </button>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
