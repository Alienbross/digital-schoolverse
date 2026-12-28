"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { useWorkspaceBase } from "@/lib/slug";
import type { ClassRow, ClassSubject, Student, Subject, Teacher, TeacherClassPick, Term } from "@/lib/types";
import { gradeFor } from "@/components/report-card";
import {
  ATTENDANCE_STATUSES,
  fetchCurrentTerm,
  plainGrade,
  todayStr,
  type AttendanceStatus,
} from "@/lib/roles";
import { btnCls, Card, ConfigBanner, inputCls, labelCls, PageHeader, Toast } from "@/components/ui";
import { LockedNotice } from "@/components/pending-banner";
import ApprovalsList from "@/components/workspace/approvals";
import ClassRegistrationLinkButton from "@/components/class-registration-link-button";
import AbsenceNoticesLog from "@/components/workspace/absence-notices";
import { queueAbsenceNotices } from "@/lib/absence-emails";
import { setTeacherClassPicks } from "@/lib/registration";
import { RemindersList } from "@/components/workspace/teacher-reminders";
import AssessmentEntry from "@/components/workspace/assessments";
import {
  countNeedingAttentionToday,
  loadTeacherReminders,
  type TeacherReminder,
} from "@/lib/teacher-reminders";
import TeacherTimetable from "@/components/workspace/teacher-timetable";
import StaffClockCard from "@/components/workspace/staff-clock-card";
import MyDuties from "@/components/workspace/my-duties";
import MessagesPanel from "@/components/workspace/messages-panel";
import ComplaintWizard from "@/components/workspace/complaint-wizard";
import { notifyHomeworkGiven } from "@/lib/homework-reminders";
import { AiAvatar, AiTypingDots } from "@/components/ai-avatar";
import {
  AI_LIVE_DRAFT_PREFIX,
  AI_LIVE_NOTE,
  fetchAiLive,
  requestAiDraft,
} from "@/lib/ai";

type Tab =
  | "reminders"
  | "classes"
  | "attendance"
  | "scores"
  | "assessments"
  | "lessons"
  | "homework"
  | "timetable"
  | "duties"
  | "cbt"
  | "messages"
  | "complaints"
  | "ai"
  | "approvals";

const TABS: { id: Tab; label: string }[] = [
  { id: "reminders", label: "Reminders" },
  { id: "classes", label: "My Classes" },
  { id: "attendance", label: "Attendance" },
  { id: "scores", label: "Scores & Results" },
  { id: "assessments", label: "Assessments" },
  { id: "lessons", label: "Lesson Notes" },
  { id: "homework", label: "Homework" },
  { id: "timetable", label: "Timetable" },
  { id: "duties", label: "My Duties" },
  { id: "cbt", label: "CBT Practice Tests" },
  { id: "messages", label: "Messages" },
  { id: "complaints", label: "Complaints" },
  { id: "ai", label: "AI Teacher Assistant" },
  { id: "approvals", label: "Approvals" },
];

type ScoreRow = { test: string; assignment: string; exam: string };

type AiDraft = {
  id: string;
  kind: string;
  title: string;
  content: string;
  status: string;
  created_at: string;
  class_id?: string | null;
  subject_id?: string | null;
};

// Shared toast message state for this workspace: setMsg infers the
// kind from the wording unless a kind is passed explicitly.
function useToastMsg() {
  const [msg, setMsgState] = useState("");
  const [msgKind, setMsgKind] = useState<"success" | "error">("success");
  const setMsg = (text: string, kind?: "success" | "error") => {
    setMsgState(text);
    setMsgKind(
      kind ??
        (/could not|please|not linked|still unmarked|out of range|no current term|nothing to save|write the question|enter a topic|pick a pupil|needs a current term/i.test(text)
          ? "error"
          : "success"),
    );
  };
  const clearMsg = () => setMsgState("");
  return { msg, msgKind, setMsg, clearMsg };
}

const AI_NOTE =
  "Demo draft - no live AI is connected. This is a template draft built from the details you entered. Review it, edit it, and approve it before using it. AI never changes a grade.";

export default function TeacherWorkspace() {
  const { schoolId, profile, loading: authLoading } = useAuth();
  const base = useWorkspaceBase();
  const [tab, setTab] = useState<Tab>("classes");
  // Deep link from the sidebar (e.g. /teacher?tab=ai): open that tab
  // on arrival and when the sidebar link is clicked while already
  // on this page, instead of the default, so the AI assistant is one
  // click away rather than the last tab in the row.
  const searchParams = useSearchParams();
  useEffect(() => {
    const wanted = searchParams.get("tab");
    if (wanted && (TABS as { id: string }[]).some((t) => t.id === wanted)) {
      setTab(wanted as Tab);
    }
  }, [searchParams]);
  const [schoolName, setSchoolName] = useState("");
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [pickerTeacherId, setPickerTeacherId] = useState("");
  const [classes, setClasses] = useState<ClassRow[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [classSubjects, setClassSubjects] = useState<ClassSubject[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [term, setTerm] = useState<Term | null>(null);
  const { msg, msgKind, setMsg, clearMsg } = useToastMsg();
  // A message belongs to the tab it was shown on - clear it when
  // the teacher switches tabs so it does not follow them around.
  useEffect(() => {
    clearMsg();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);
  const [complaintRefresh, setComplaintRefresh] = useState(0);
  const [remindersRefresh, setRemindersRefresh] = useState(0);
  // Classes (and subjects) this teacher picked themself at
  // registration (migration 0011) - they count as classes taught.
  const [myPicks, setMyPicks] = useState<TeacherClassPick[]>([]);
  const [showPickEditor, setShowPickEditor] = useState(false);
  const [editPickedClasses, setEditPickedClasses] = useState<string[]>([]);
  const [editPickedSubjects, setEditPickedSubjects] = useState<Record<string, string[]>>({});
  // Teacher reminders (step 3): computed from live data, read-only.
  const [reminders, setReminders] = useState<TeacherReminder[]>([]);
  const [remindersLoaded, setRemindersLoaded] = useState(false);

  // The teacher this workspace is for: the signed-in teacher, or - for
  // the platform owner / school admin previewing - a teacher they pick.
  const isPreview = profile?.role === "platform_owner" || profile?.role === "school_admin";
  const teacherId = profile?.teacher_id ?? pickerTeacherId;
  const me = teachers.find((t) => t.id === teacherId);
  // Pending accounts (migration 0006) may complete their profile/setup
  // only. Registers, scores, messages and the rest stay locked until
  // the school admin approves them.
  const isPending = !isPreview && profile?.status === "Pending";
  const [editFirst, setEditFirst] = useState("");
  const [editLast, setEditLast] = useState("");
  const [editPhone, setEditPhone] = useState("");

  const [baseLoaded, setBaseLoaded] = useState(false);
  const loadBase = async () => {
    if (!schoolId) return;
    const [
      { data: s }, { data: t }, { data: c }, { data: sub },
      { data: cs }, { data: pk }, { data: st }, currentTerm,
    ] = await Promise.all([
      supabase.from("schools").select("name").eq("id", schoolId).single(),
      supabase.from("teachers").select("*").eq("school_id", schoolId).order("last_name"),
      supabase.from("classes").select("*").eq("school_id", schoolId).order("name"),
      supabase.from("subjects").select("*").eq("school_id", schoolId).order("name"),
      supabase.from("class_subjects").select("*"),
      supabase.from("teacher_class_picks").select("*").eq("school_id", schoolId),
      supabase.from("students").select("*").eq("school_id", schoolId).order("last_name"),
      fetchCurrentTerm(schoolId),
    ]);
    setSchoolName((s as { name: string } | null)?.name ?? "");
    setTeachers((t as Teacher[] | null) ?? []);
    setClasses((c as ClassRow[] | null) ?? []);
    setSubjects((sub as Subject[] | null) ?? []);
    setClassSubjects((cs as ClassSubject[] | null) ?? []);
    setMyPicks((pk as TeacherClassPick[] | null) ?? []);
    setStudents((st as Student[] | null) ?? []);
    setTerm(currentTerm);
    setBaseLoaded(true);
  };

  useEffect(() => {
    if (isSupabaseConfigured && !authLoading) loadBase();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, schoolId]);

  // Reminders refresh whenever the teacher, their classes or the
  // term change - and after a register / score save, which clears
  // the reminder it answers. Recomputed from live data each time.
  useEffect(() => {
    if (!schoolId || !teacherId || isPending) {
      setReminders([]);
      setRemindersLoaded(true);
      return;
    }
    setRemindersLoaded(false);
    (async () => {
      setReminders(
        await loadTeacherReminders({
          schoolId,
          teacherId,
          myClasses,
          myClassIds,
          classSubjects,
          students,
          term,
          subjectName,
        }),
      );
      setRemindersLoaded(true);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schoolId, teacherId, term?.id, classes.length, classSubjects.length, students.length, remindersRefresh]);

  /* eslint-disable react-hooks/set-state-in-effect -- prefill from the loaded record, as elsewhere in this codebase */
  useEffect(() => {
    if (me) {
      setEditFirst(me.first_name);
      setEditLast(me.last_name);
      setEditPhone(me.phone ?? "");
    }
  }, [me?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  /* eslint-enable react-hooks/set-state-in-effect */

  const saveMyDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!me || !editFirst.trim() || !editLast.trim()) return;
    const { error } = await supabase
      .from("teachers")
      .update({
        first_name: editFirst.trim(),
        last_name: editLast.trim(),
        phone: editPhone.trim() || null,
      })
      .eq("id", me.id);
    setMsg(error ? `Could not save: ${error.message}` : "Your details are saved.");
    if (!error) loadBase();
  };

  // Classes I teach: subjects assigned to me, plus classes where I am
  // the class teacher, plus the classes I picked myself.
  const myClassIds = useMemo(() => {
    if (!teacherId) return [];
    const ids = new Set<string>();
    for (const cs of classSubjects) if (cs.teacher_id === teacherId) ids.add(cs.class_id);
    for (const c of classes) if (c.class_teacher_id === teacherId) ids.add(c.id);
    for (const pk of myPicks) if (pk.teacher_id === teacherId) ids.add(pk.class_id);
    return [...ids];
  }, [teacherId, classSubjects, classes, myPicks]);

  const myClasses = classes.filter((c) => myClassIds.includes(c.id));
  const mySubjectIds = useMemo(() => {
    if (!teacherId) return new Set<string>();
    const ids = new Set(classSubjects.filter((cs) => cs.teacher_id === teacherId).map((cs) => cs.subject_id));
    for (const pk of myPicks) if (pk.teacher_id === teacherId && pk.subject_id) ids.add(pk.subject_id);
    return ids;
  }, [teacherId, classSubjects, myPicks]);

  // Change the classes I teach: replaces my picks (migration 0011).
  const openPickEditor = () => {
    const mine = myPicks.filter((p) => p.teacher_id === teacherId);
    setEditPickedClasses([...new Set(mine.map((p) => p.class_id))]);
    const subs: Record<string, string[]> = {};
    for (const p of mine) {
      if (p.subject_id) subs[p.class_id] = [...(subs[p.class_id] ?? []), p.subject_id];
    }
    setEditPickedSubjects(subs);
    setShowPickEditor(true);
  };

  const savePicks = async () => {
    if (!teacherId) return;
    if (baseLoaded && !me && !isPreview) {
      setMsg("Your teacher record is not linked yet - ask your school admin to link it.", "error");
      return;
    }
    const picks: { class_id: string; subject_id: string | null }[] = editPickedClasses.flatMap((cId) => {
      const subs = editPickedSubjects[cId] ?? [];
      return subs.length > 0
        ? subs.map((sId) => ({ class_id: cId, subject_id: sId as string | null }))
        : [{ class_id: cId, subject_id: null as string | null }];
    });
    const res = await setTeacherClassPicks(teacherId, picks);
    if (!res.ok) {
      setMsg(res.error ?? "Could not save your classes.");
      return;
    }
    setMsg("Your classes are saved.");
    setShowPickEditor(false);
    loadBase();
  };

  const subjectsOf = (classId: string) =>
    classSubjects
      .filter((cs) => cs.class_id === classId)
      .map((cs) => subjects.find((s) => s.id === cs.subject_id))
      .filter((s): s is Subject => !!s);
  const pupilsOf = (classId: string) => students.filter((s) => s.class_id === classId);
  const subjectName = (id: string | null) => subjects.find((s) => s.id === id)?.name ?? "-";
  const className = (id: string) => classes.find((c) => c.id === id)?.name ?? "-";
  const pupilName = (s: Student) => `${s.first_name} ${s.last_name}`;
  const teacherNames: Record<string, string> = {};
  for (const t of teachers) teacherNames[t.id] = `${t.first_name} ${t.last_name}`;
  const pupilLabels: Record<string, string> = {};
  for (const s of students) pupilLabels[s.id] = `${pupilName(s)} · ${className(s.class_id ?? "")}`;

  if (!teacherId && !authLoading) {
    return (
      <div>
        <ConfigBanner />
        <PageHeader title="Teacher workspace" sub="Your classes, registers, scores and lesson notes." />
        {isPreview ? (
          <Card>
            <p className="text-sm">You are signed in as {profile?.role.replace("_", " ")}. Pick a teacher to preview their workspace:</p>
            <select className={`${inputCls} mt-3 max-w-sm`} value={pickerTeacherId} onChange={(e) => setPickerTeacherId(e.target.value)}>
              <option value="">- Choose a teacher -</option>
              {teachers.map((t) => (
                <option key={t.id} value={t.id}>{t.first_name} {t.last_name}</option>
              ))}
            </select>
            {teachers.length === 0 && <p className="mt-2 text-sm text-slate-500">No teachers in this school yet - add them under Teachers &amp; Staff first.</p>}
          </Card>
        ) : (
          <>
            <StaffClockCard />
            <Card>
              <p className="text-sm text-slate-500">
                Your teacher record is not linked yet - ask your school admin to link it.
              </p>
            </Card>
          </>
        )}
      </div>
    );
  }

  return (
    <div>
      <ConfigBanner />
      <PageHeader
        title={`Teacher workspace${me ? ` - ${me.first_name} ${me.last_name}` : ""}`}
        sub={schoolName || "Your classes, registers, scores and lesson notes."}
      />
      {!isPreview && !isPending && <StaffClockCard />}
      {isPreview && (
        <div className="mb-4 flex items-center gap-2 text-sm">
          <label className="font-semibold text-slate-600">Viewing as teacher:</label>
          <select className={`${inputCls} max-w-xs`} value={pickerTeacherId} onChange={(e) => setPickerTeacherId(e.target.value)}>
            {teachers.map((t) => (
              <option key={t.id} value={t.id}>{t.first_name} {t.last_name}</option>
            ))}
          </select>
        </div>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        {TABS.filter((t) => {
          // Approvals only for teachers who can actually decide
          // something: a class teacher, or senior staff. Never while
          // this teacher's own account is still pending.
          if (t.id === "approvals")
            return !isPending && (myClassIds.length > 0 || !!me?.can_approve_parents);
          return true;
        }).map((t) => {
          const locked = !!isPending && t.id !== "classes" && t.id !== "reminders";
          const reminderBadge =
            t.id === "reminders" && remindersLoaded
              ? countNeedingAttentionToday(reminders)
              : 0;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              disabled={locked}
              title={locked ? "Locked until your account is approved" : undefined}
              className={`rounded-full px-3 py-1.5 text-sm font-semibold disabled:opacity-50 ${tab === t.id ? "bg-royal text-white" : "border border-line bg-white text-slate-600"}`}
            >
              {t.label}
              {reminderBadge > 0 && (
                <span className={`ml-1 rounded-full px-1.5 py-0.5 text-xs font-bold ${tab === t.id ? "bg-white text-royal" : "bg-red-600 text-white"}`}>
                  {reminderBadge}
                </span>
              )}
              {locked ? " 🔒" : ""}
            </button>
          );
        })}
      </div>
      {remindersLoaded && !isPending && countNeedingAttentionToday(reminders) > 0 && tab !== "reminders" && (
        <button
          onClick={() => setTab("reminders")}
          className="mb-4 w-full rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-left text-sm font-semibold text-amber-800"
        >
          {countNeedingAttentionToday(reminders)} task{countNeedingAttentionToday(reminders) === 1 ? "" : "s"} need{countNeedingAttentionToday(reminders) === 1 ? "s" : ""} your attention today - see Reminders →
        </button>
      )}
      <Toast message={msg || null} kind={msgKind} onDismiss={clearMsg} />
      {baseLoaded && teacherId && !me && !isPreview && (
        <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-800">
          Your teacher record is not linked yet - ask your school admin to link it.
        </div>
      )}
      {isPending && tab !== "classes" && (
        <LockedNotice what="This part of the teacher workspace" />
      )}

      {tab === "reminders" && (
        <RemindersList
          reminders={reminders}
          onGo={(target) => setTab(target)}
          teacherEmail={me?.email ?? profile?.email ?? ""}
          teacherName={
            me ? `${me.first_name} ${me.last_name}` : (profile?.display_name ?? "Teacher")
          }
          schoolName={schoolName}
        />
      )}

      {tab === "classes" && (
        <div className="space-y-4">
          {isPending && me && (
            <Card>
              <h2 className="mb-1 font-semibold">My profile</h2>
              <p className="mb-3 text-sm text-slate-500">
                Complete your details while you wait for approval. Pick the
                classes you teach below - those show here once saved.
              </p>
              <form onSubmit={saveMyDetails} className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div><label className={labelCls}>First name</label><input className={inputCls} value={editFirst} onChange={(e) => setEditFirst(e.target.value)} /></div>
                  <div><label className={labelCls}>Last name</label><input className={inputCls} value={editLast} onChange={(e) => setEditLast(e.target.value)} /></div>
                </div>
                <div><label className={labelCls}>Phone</label><input className={inputCls} value={editPhone} onChange={(e) => setEditPhone(e.target.value)} /></div>
                <button className={btnCls}>Save my details</button>
              </form>
            </Card>
          )}
          <div className="grid gap-4 md:grid-cols-2">
          {myClasses.length === 0 && (
            <Card><p className="text-sm text-slate-500">No classes assigned to you yet. Pick the classes you teach below, or ask the school admin to assign subjects and class teachers under Classes &amp; Arms and Subjects.</p></Card>
          )}
          {myClasses.map((c) => {
            const subs = subjectsOf(c.id);
            const pupils = pupilsOf(c.id);
            const isFormTeacher = c.class_teacher_id === teacherId;
            return (
              <Card key={c.id}>
                <h2 className="font-semibold">{c.name} {isFormTeacher && <span className="ml-1 rounded-full bg-royal px-2 py-0.5 text-xs text-white">Class teacher</span>}</h2>
                <p className="mt-1 text-sm text-slate-500">{c.stage}{c.arm ? ` · Arm ${c.arm}` : ""} · {pupils.length} pupil{pupils.length === 1 ? "" : "s"}</p>
                <p className="mt-2 text-sm"><strong>Subjects I teach here:</strong> {subs.filter((s) => mySubjectIds.has(s.id) || isFormTeacher).map((s) => s.name).join(", ") || "-"}</p>
                <p className="mt-1 text-sm text-slate-500">All subjects in this class: {subs.map((s) => s.name).join(", ") || "None assigned yet"}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button className={btnCls} onClick={() => setTab("attendance")}>Take register →</button>
                  <button className="rounded-lg border border-line px-4 py-2 text-sm font-semibold" onClick={() => setTab("scores")}>Enter scores →</button>
                  {base && (
                    <ClassRegistrationLinkButton slug={base.slice(1)} classId={c.id} className={c.name} />
                  )}
                </div>
                {pupils.length > 0 && (
                  <ul className="mt-3 space-y-1 text-sm">
                    {pupils.map((p) => (
                      <li key={p.id} className="flex items-center justify-between gap-2 rounded-lg bg-mist px-3 py-1.5">
                        <span>{p.first_name} {p.last_name}</span>
                        <Link href={`${base}/students/${p.id}/profile`} className="font-semibold text-royal">Profile →</Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            );
          })}
          </div>
          {!isPreview && baseLoaded && !me ? (
            <Card>
              <p className="text-sm text-slate-500">
                Your teacher record is not linked yet - ask your school admin to link it.
              </p>
            </Card>
          ) : !isPreview && (
            <Card>
              <h2 className="font-semibold">Classes I teach</h2>
              <p className="mt-1 text-sm text-slate-500">
                Pick the classes you teach yourself - and the subjects in
                each class. A picked class opens its register, scores and
                homework to you once your account is approved.
              </p>
              {!showPickEditor ? (
                <button className="mt-3 rounded-lg border border-line px-4 py-2 text-sm font-semibold" onClick={openPickEditor}>
                  Change the classes I teach
                </button>
              ) : (
                <div className="mt-3 space-y-2">
                  {classes.map((c) => {
                    const subs = subjectsOf(c.id);
                    const checked = editPickedClasses.includes(c.id);
                    return (
                      <div key={c.id} className="rounded-lg bg-mist px-3 py-2">
                        <label className="flex items-center gap-2 text-sm font-semibold">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setEditPickedClasses((prev) =>
                                prev.includes(c.id) ? prev.filter((x) => x !== c.id) : [...prev, c.id],
                              )
                            }
                          />
                          {c.name}
                          {c.arm ? ` · Arm ${c.arm}` : ""}
                        </label>
                        {checked && subs.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-2 pl-6">
                            {subs.map((s) => (
                              <label key={s.id} className="flex items-center gap-1 rounded-full border border-line bg-white px-2 py-1 text-xs font-semibold text-slate-600">
                                <input
                                  type="checkbox"
                                  checked={(editPickedSubjects[c.id] ?? []).includes(s.id)}
                                  onChange={() =>
                                    setEditPickedSubjects((prev) => {
                                      const current = prev[c.id] ?? [];
                                      const next = current.includes(s.id)
                                        ? current.filter((x) => x !== s.id)
                                        : [...current, s.id];
                                      return { ...prev, [c.id]: next };
                                    })
                                  }
                                />
                                {s.name}
                              </label>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {classes.length === 0 && (
                    <p className="text-sm text-slate-500">No classes yet - the school admin creates them first.</p>
                  )}
                  <div className="flex gap-2 pt-1">
                    <button className={btnCls} onClick={() => void savePicks()}>Save my classes</button>
                    <button className="rounded-lg border border-line px-4 py-2 text-sm font-semibold" onClick={() => setShowPickEditor(false)}>Cancel</button>
                  </div>
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {tab === "attendance" && !isPending && (
        <AttendanceSection
          schoolId={schoolId ?? ""}
          schoolName={schoolName}
          myClasses={myClasses}
          pupilsOf={pupilsOf}
          term={term}
          onSaved={() => setRemindersRefresh((n) => n + 1)}
        />
      )}

      {tab === "scores" && !isPending && (
        <ScoresSection
          schoolId={schoolId ?? ""}
          myClasses={myClasses}
          subjectsOf={subjectsOf}
          pupilsOf={pupilsOf}
          term={term}
          base={base}
        />
      )}

      {tab === "assessments" && !isPending && (
        <AssessmentEntry
          schoolId={schoolId ?? ""}
          classes={myClasses}
          pupilsOf={pupilsOf}
          term={term}
          termLoading={!baseLoaded}
        />
      )}

      {tab === "lessons" && !isPending && (
        <LessonNotesSection schoolId={schoolId ?? ""} myClasses={myClasses} subjectsOf={subjectsOf} />
      )}

      {tab === "homework" && !isPending && (
        <HomeworkSection schoolId={schoolId ?? ""} teacherId={teacherId ?? ""} myClasses={myClasses} subjectsOf={subjectsOf} term={term} />
      )}

      {tab === "timetable" && !isPending && (
        <TeacherTimetable
          schoolId={schoolId ?? ""}
          teacherId={teacherId ?? null}
          classNames={Object.fromEntries(classes.map((c) => [c.id, c.name]))}
          subjectNames={Object.fromEntries(subjects.map((x) => [x.id, x.name]))}
        />
      )}

      {tab === "duties" && !isPending && (
        <MyDuties
          schoolId={schoolId ?? ""}
          teacherId={teacherId ?? null}
          teacherNames={teacherNames}
        />
      )}

      {tab === "cbt" && !isPending && (
        <CbtBuilderSection schoolId={schoolId ?? ""} myClasses={myClasses} subjectsOf={subjectsOf} subjectName={subjectName} />
      )}

      {tab === "messages" && !isPending && (
        <MessagesPanel
          schoolId={schoolId ?? ""}
          identity={{ senderRole: "Teacher", teacherId: teacherId ?? null, studentId: null, parentId: null }}
          studentOptions={students.filter((s) => myClassIds.includes(s.class_id ?? "")).map((s) => s.id)}
          studentLabels={pupilLabels}
        />
      )}

      {tab === "complaints" && !isPending && (
        <div className="space-y-4">
          <ComplaintWizard
            schoolId={schoolId ?? ""}
            raisedBy="Teacher"
            reporterName={me ? `${me.first_name} ${me.last_name}` : ""}
            studentOptions={students.filter((s) => myClassIds.includes(s.class_id ?? "")).map((s) => s.id)}
            studentLabels={pupilLabels}
            onSubmitted={() => setComplaintRefresh((n) => n + 1)}
          />
          <ComplaintList schoolId={schoolId ?? ""} pupilLabels={pupilLabels} refreshKey={complaintRefresh} />
        </div>
      )}

      {tab === "ai" && !isPending && (
        <AiAssistantSection
          schoolId={schoolId ?? ""}
          schoolSlug={base.replace(/^\//, "")}
          myClasses={myClasses}
          subjectsOf={subjectsOf}
          pupilsOf={pupilsOf}
          term={term}
          subjectName={subjectName}
          className={className}
        />
      )}

      {tab === "approvals" && !isPending && schoolId && (
        <ApprovalsList
          schoolId={schoolId}
          scope="teacher"
          myClassIds={myClassIds}
          canApproveParents={!!me?.can_approve_parents}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- attendance

function AttendanceSection({
  schoolId, schoolName, myClasses, pupilsOf, term, onSaved,
}: {
  schoolId: string;
  schoolName: string;
  myClasses: ClassRow[];
  pupilsOf: (classId: string) => Student[];
  term: Term | null;
  onSaved: () => void;
}) {
  const [classId, setClassId] = useState(myClasses[0]?.id ?? "");
  const [date, setDate] = useState(todayStr());
  const [marks, setMarks] = useState<Record<string, AttendanceStatus>>({});
  // Optional reason per pupil, asked only for Absent / Late. It is
  // saved on the register row and copied into the parent email.
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);
  const { msg, msgKind, setMsg, clearMsg } = useToastMsg();
  const [saving, setSaving] = useState(false);
  const [logRefresh, setLogRefresh] = useState(0);
  const pupils = pupilsOf(classId);

  useEffect(() => {
    if (!classId) return;
    setLoaded(false);
    (async () => {
      const { data } = await supabase
        .from("attendance_records")
        .select("student_id, status, reason")
        .eq("class_id", classId)
        .eq("record_date", date);
      const map: Record<string, AttendanceStatus> = {};
      const rmap: Record<string, string> = {};
      for (const r of (data as { student_id: string; status: string; reason: string | null }[] | null) ?? []) {
        map[r.student_id] = r.status as AttendanceStatus;
        if (r.reason) rmap[r.student_id] = r.reason;
      }
      setMarks(map);
      setReasons(rmap);
      setLoaded(true);
    })();
  }, [classId, date]);

  useEffect(() => {
    if (myClasses.length > 0 && !classId) setClassId(myClasses[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myClasses]);

  const counts = ATTENDANCE_STATUSES.map((s) => ({
    s,
    n: pupils.filter((p) => marks[p.id] === s).length,
  }));

  const save = async () => {
    const unmarked = pupils.filter((p) => !marks[p.id]);
    if (unmarked.length > 0) {
      setMsg(`${unmarked.length} pupil(s) still unmarked - mark everyone or use “Mark all present” first.`);
      return;
    }
    setSaving(true);
    const rows = pupils.map((p) => ({
      school_id: schoolId,
      class_id: classId,
      student_id: p.id,
      term_id: term?.id ?? null,
      record_date: date,
      status: marks[p.id],
      reason: (reasons[p.id]?.trim() || null) as string | null,
    }));
    const { error } = await supabase
      .from("attendance_records")
      .upsert(rows, { onConflict: "student_id,record_date" });
    if (error) {
      setSaving(false);
      setMsg(`Could not save the register: ${error.message}`);
      return;
    }
    // Register saved. Queue an absence email (Absent) or a milder
    // late notice (Late) for each linked parent of every pupil
    // marked so. No real email leaves the portal yet - the rows are
    // labelled Queued and shown in the portal instead (migration
    // 0008). Pupils re-marked Present / Excused have their
    // still-queued notices for this day cleared.
    const marked = pupils
      .filter((p) => marks[p.id] === "Absent" || marks[p.id] === "Late")
      .map((p) => ({
        student: p,
        status: marks[p.id] as "Absent" | "Late",
        reason: reasons[p.id]?.trim() || null,
      }));
    const presentStudentIds = pupils
      .filter((p) => marks[p.id] === "Present" || marks[p.id] === "Excused")
      .map((p) => p.id);
    const className = myClasses.find((c) => c.id === classId)?.name ?? "";
    const queued = await queueAbsenceNotices({
      schoolId,
      schoolName,
      classId,
      className,
      termId: term?.id ?? null,
      recordDate: date,
      marked,
      presentStudentIds,
    });
    setSaving(false);
    setLogRefresh((n) => n + 1);
    let notice = `Register saved for ${date} - ${pupils.length} pupils. Saving again updates the same day in place.`;
    if (queued.error) {
      notice += ` The register is saved, but the absence emails could not be queued: ${queued.error}`;
    } else if (marked.length > 0) {
      const absent = marked.filter((m) => m.status === "Absent").length;
      const late = marked.filter((m) => m.status === "Late").length;
      const parts: string[] = [];
      if (absent > 0) parts.push(`${absent} absence email${absent === 1 ? "" : "s"} queued`);
      if (late > 0) parts.push(`${late} late notice${late === 1 ? "" : "s"} queued`);
      if (queued.unreachable > 0) parts.push(`${queued.unreachable} parent${queued.unreachable === 1 ? " has" : "s have"} no email on record - flagged in the log below`);
      notice += ` ${parts.join(", ")}. No real email sent yet - no live email provider is connected.`;
    }
    setMsg(notice);
    onSaved();
  };

  return (
    <div className="space-y-4">
    <Card>
      <div className="mb-3 flex flex-wrap gap-3">
        <div>
          <label className={labelCls}>Class</label>
          <select className={inputCls} value={classId} onChange={(e) => setClassId(e.target.value)}>
            {myClasses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div>
          <label className={labelCls}>Date</label>
          <input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="flex items-end gap-2">
          <button className="rounded-lg border border-line px-4 py-2 text-sm font-semibold" onClick={() => {
            const next: Record<string, AttendanceStatus> = {};
            for (const p of pupils) next[p.id] = "Present";
            setMarks(next);
          }}>
            Mark all present
          </button>
          <button className={btnCls} disabled={saving || !loaded} onClick={save}>Save register</button>
        </div>
      </div>
      {term && <p className="mb-3 text-xs text-slate-500">Term: {term.session} - {term.name}</p>}
      <Toast message={msg || null} kind={msgKind} onDismiss={clearMsg} />
      {!loaded ? (
        <p className="text-sm text-slate-500">Loading register…</p>
      ) : pupils.length === 0 ? (
        <p className="text-sm text-slate-500">No pupils in this class yet.</p>
      ) : (
        <>
          <p className="mb-3 text-sm text-slate-500">{counts.map((c) => `${c.s}: ${c.n}`).join(" · ")} · {pupils.filter((p) => !marks[p.id]).length} unmarked</p>
          <ul className="space-y-2 text-sm">
            {pupils.map((p) => (
              <li key={p.id} className="rounded-lg bg-mist px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span><strong>{p.first_name} {p.last_name}</strong> <span className="text-xs text-slate-500">{p.admission_no}</span></span>
                  <span className="flex gap-1">
                    {ATTENDANCE_STATUSES.map((s) => (
                      <button
                        key={s}
                        onClick={() => setMarks({ ...marks, [p.id]: s })}
                        className={`rounded-full px-2.5 py-1 text-xs font-semibold ${marks[p.id] === s ? "bg-royal text-white" : "bg-white text-slate-600 border border-line"}`}
                      >
                        {s}
                      </button>
                    ))}
                  </span>
                </div>
                {(marks[p.id] === "Absent" || marks[p.id] === "Late") && (
                  <input
                    className={`${inputCls} mt-2`}
                    value={reasons[p.id] ?? ""}
                    onChange={(e) => setReasons({ ...reasons, [p.id]: e.target.value })}
                    placeholder="Reason (optional) - goes into the email to the parent"
                  />
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
      <AbsenceNoticesLog
        schoolId={schoolId}
        classId={classId || undefined}
        date={date}
        mode="staff"
        title="Absence emails - this class, this day"
        refreshKey={logRefresh}
      />
    </div>
  );
}

// ---------------------------------------------------------------- scores

function ScoresSection({
  schoolId, myClasses, subjectsOf, pupilsOf, term, base,
}: {
  schoolId: string;
  myClasses: ClassRow[];
  subjectsOf: (classId: string) => Subject[];
  pupilsOf: (classId: string) => Student[];
  term: Term | null;
  base: string;
}) {
  const [classId, setClassId] = useState(myClasses[0]?.id ?? "");
  const [subjectId, setSubjectId] = useState("");
  const [rows, setRows] = useState<Record<string, ScoreRow>>({});
  const { msg, msgKind, setMsg, clearMsg } = useToastMsg();
  const [saving, setSaving] = useState(false);
  const subjects = subjectsOf(classId);
  const pupils = pupilsOf(classId);

  useEffect(() => {
    if (myClasses.length > 0 && !classId) setClassId(myClasses[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myClasses]);
  useEffect(() => {
    if (subjects.length > 0 && !subjectId) setSubjectId(subjects[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subjects]);

  useEffect(() => {
    if (!classId || !subjectId || !term) return;
    (async () => {
      const { data } = await supabase
        .from("score_records")
        .select("*")
        .eq("class_id", classId)
        .eq("subject_id", subjectId)
        .eq("term_id", term.id);
      const map: Record<string, ScoreRow> = {};
      for (const r of (data as { student_id: string; test_score: number | null; assignment_score: number | null; exam_score: number | null }[] | null) ?? [])
        map[r.student_id] = {
          test: r.test_score === null ? "" : String(r.test_score),
          assignment: r.assignment_score === null ? "" : String(r.assignment_score),
          exam: r.exam_score === null ? "" : String(r.exam_score),
        };
      setRows(map);
    })();
  }, [classId, subjectId, term]);

  const num = (v: string) => (v.trim() === "" ? null : Number(v));
  const valid = (v: string, max: number) => {
    if (v.trim() === "") return true;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= max;
  };
  const totalOf = (r: ScoreRow) =>
    (num(r.test) ?? 0) + (num(r.assignment) ?? 0) + (num(r.exam) ?? 0);

  const anyInvalid = pupils.some((p) => {
    const r = rows[p.id] ?? { test: "", assignment: "", exam: "" };
    return !valid(r.test, 20) || !valid(r.assignment, 10) || !valid(r.exam, 70);
  });

  // Class positions by average across all subjects this term.
  const [positions, setPositions] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!term || pupils.length === 0) return;
    (async () => {
      const ids = pupils.map((p) => p.id);
      const { data } = await supabase
        .from("score_records")
        .select("student_id, test_score, assignment_score, exam_score")
        .eq("term_id", term.id)
        .in("student_id", ids);
      const totals = new Map<string, { sum: number; n: number }>();
      for (const r of (data as { student_id: string; test_score: number | null; assignment_score: number | null; exam_score: number | null }[] | null) ?? []) {
        const cur = totals.get(r.student_id) ?? { sum: 0, n: 0 };
        cur.sum += (r.test_score ?? 0) + (r.assignment_score ?? 0) + (r.exam_score ?? 0);
        cur.n += 1;
        totals.set(r.student_id, cur);
      }
      const ranked = [...totals.entries()]
        .map(([id, t]) => ({ id, avg: t.n > 0 ? t.sum / t.n : 0 }))
        .sort((a, b) => b.avg - a.avg);
      const map: Record<string, number> = {};
      ranked.forEach((r, i) => { map[r.id] = i + 1; });
      setPositions(map);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term, classId, rows]);

  const save = async () => {
    if (anyInvalid) {
      setMsg("Some scores are out of range - Test max 20, Assignment max 10, Exam max 70. Fix the red boxes first.");
      return;
    }
    if (!term) {
      setMsg("No current term is set - ask the school admin to mark a term current in School Setup.");
      return;
    }
    setSaving(true);
    const payload = pupils
      .filter((p) => {
        const r = rows[p.id];
        return r && (r.test.trim() !== "" || r.assignment.trim() !== "" || r.exam.trim() !== "");
      })
      .map((p) => {
        const r = rows[p.id];
        return {
          school_id: schoolId,
          class_id: classId,
          subject_id: subjectId,
          student_id: p.id,
          term_id: term.id,
          test_score: num(r.test),
          assignment_score: num(r.assignment),
          exam_score: num(r.exam),
        };
      });
    if (payload.length === 0) {
      setMsg("Nothing to save yet - enter at least one score.");
      setSaving(false);
      return;
    }
    const { error } = await supabase
      .from("score_records")
      .upsert(payload, { onConflict: "student_id,subject_id,term_id" });
    setSaving(false);
    setMsg(error ? `Could not save scores: ${error.message}` : `Saved ${payload.length} score row(s). Saving again updates them in place.`);
  };

  return (
    <Card>
      <div className="mb-3 flex flex-wrap gap-3">
        <div>
          <label className={labelCls}>Class</label>
          <select className={inputCls} value={classId} onChange={(e) => { setClassId(e.target.value); setSubjectId(""); }}>
            {myClasses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div>
          <label className={labelCls}>Subject</label>
          <select className={inputCls} value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
            {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div className="flex items-end">
          <button className={btnCls} disabled={saving || anyInvalid} onClick={save}>Save scores</button>
        </div>
      </div>
      {term ? (
        <p className="mb-3 text-xs text-slate-500">Term: {term.session} - {term.name} · Test /20 · Assignment /10 · Exam /70 · Grades: A 70+, B 60–69, C 50–59, D 45–49, E 40–44, F below 40.</p>
      ) : (
        <p className="mb-3 text-xs text-amber-700">No current term is set - scores need a current term. Ask the school admin to mark one current in School Setup.</p>
      )}
      {anyInvalid && <p className="mb-3 text-sm font-semibold text-red-700">Out-of-range scores are highlighted red and block saving.</p>}
      <Toast message={msg || null} kind={msgKind} onDismiss={clearMsg} />
      {pupils.length === 0 ? (
        <p className="text-sm text-slate-500">No pupils in this class yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="bg-mist text-left">
                <th className="border border-line px-2 py-2">Pupil</th>
                <th className="border border-line px-2 py-2">Test /20</th>
                <th className="border border-line px-2 py-2">Assign. /10</th>
                <th className="border border-line px-2 py-2">Exam /70</th>
                <th className="border border-line px-2 py-2">Total /100</th>
                <th className="border border-line px-2 py-2">Grade</th>
                <th className="border border-line px-2 py-2">Position</th>
              </tr>
            </thead>
            <tbody>
              {pupils.map((p) => {
                const r = rows[p.id] ?? { test: "", assignment: "", exam: "" };
                const total = totalOf(r);
                const hasAny = r.test !== "" || r.assignment !== "" || r.exam !== "";
                const set = (k: keyof ScoreRow, v: string) => setRows({ ...rows, [p.id]: { ...r, [k]: v } });
                return (
                  <tr key={p.id}>
                    <td className="border border-line px-2 py-2 font-medium">{p.first_name} {p.last_name}</td>
                    <td className="border border-line px-2 py-2">
                      <input className={`${inputCls} w-20 ${valid(r.test, 20) ? "" : "border-red-500 bg-red-50"}`} value={r.test} inputMode="numeric" onChange={(e) => set("test", e.target.value)} />
                    </td>
                    <td className="border border-line px-2 py-2">
                      <input className={`${inputCls} w-20 ${valid(r.assignment, 10) ? "" : "border-red-500 bg-red-50"}`} value={r.assignment} inputMode="numeric" onChange={(e) => set("assignment", e.target.value)} />
                    </td>
                    <td className="border border-line px-2 py-2">
                      <input className={`${inputCls} w-20 ${valid(r.exam, 70) ? "" : "border-red-500 bg-red-50"}`} value={r.exam} inputMode="numeric" onChange={(e) => set("exam", e.target.value)} />
                    </td>
                    <td className="border border-line px-2 py-2 font-semibold">{hasAny ? total : "-"}</td>
                    <td className="border border-line px-2 py-2 font-semibold">{hasAny ? gradeFor(total) : "-"}</td>
                    <td className="border border-line px-2 py-2">{positions[p.id] ? `${positions[p.id]}${positions[p.id] === 1 ? "st" : positions[p.id] === 2 ? "nd" : positions[p.id] === 3 ? "rd" : "th"}` : "-"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="mt-3 text-xs text-slate-500">
            Pupils can see their own report cards from their workspace
            {base ? ` (${base}/student)` : ""} once scores are saved.
          </p>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- lesson notes

function LessonNotesSection({
  schoolId, myClasses, subjectsOf,
}: {
  schoolId: string;
  myClasses: ClassRow[];
  subjectsOf: (classId: string) => Subject[];
}) {
  const [classId, setClassId] = useState(myClasses[0]?.id ?? "");
  const [subjectId, setSubjectId] = useState("");
  const [title, setTitle] = useState("");
  const [topic, setTopic] = useState("");
  const [objectives, setObjectives] = useState("");
  const [drafts, setDrafts] = useState<AiDraft[]>([]);
  const { msg, msgKind, setMsg, clearMsg } = useToastMsg();
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const subjects = subjectsOf(classId);
  const myClassIdsKey = myClasses.map((c) => c.id).join(",");

  const load = async () => {
    // ai_drafts has no teacher_id column, so scope the list to the
    // classes this teacher teaches instead of every school draft.
    const classIds = myClassIdsKey ? myClassIdsKey.split(",") : [];
    if (classIds.length === 0) {
      setDrafts([]);
      return;
    }
    const { data } = await supabase
      .from("ai_drafts")
      .select("*")
      .eq("school_id", schoolId)
      .eq("kind", "lesson_notes")
      .in("class_id", classIds)
      .order("created_at", { ascending: false })
      .limit(20);
    setDrafts((data as AiDraft[] | null) ?? []);
  };
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [schoolId, myClassIdsKey]);
  useEffect(() => {
    if (subjects.length > 0 && !subjectId) setSubjectId(subjects[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subjects]);

  const cancelEdit = () => {
    setEditingId(null);
    setTitle(""); setTopic(""); setObjectives("");
  };

  // Load a saved draft back into the form. Topic and objectives are
  // read back out of the saved note text.
  const startEdit = (d: AiDraft) => {
    const topicMatch = d.content.match(/^Topic: (.*)$/m);
    const objMatch = d.content.match(/Objectives:\n([\s\S]*?)\n\n1\. Introduction/);
    const savedObjectives = (objMatch?.[1] ?? "").trim();
    setEditingId(d.id);
    setTitle(d.title);
    setTopic(topicMatch?.[1]?.trim() ?? "");
    setObjectives(savedObjectives === "(add your objectives)" ? "" : savedObjectives);
    if (d.class_id) setClassId(d.class_id);
    if (d.subject_id) setSubjectId(d.subject_id);
    clearMsg();
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingRef.current) return;
    if (!title.trim() || !topic.trim()) {
      setMsg("Please add a lesson title and a topic before saving.", "error");
      return;
    }
    // Objectives are optional in this form, so a blank box saves
    // blank - no placeholder text is baked into the note.
    const content = `Lesson: ${title.trim()}\nTopic: ${topic.trim()}\nObjectives:\n${objectives.trim()}\n\n1. Introduction - what pupils should already know.\n2. Main teaching - explain the topic in small steps, with examples.\n3. Class activity - pupils practise together.\n4. Assessment - quick questions to check understanding.\n5. Homework - set from the Homework tab.`;
    savingRef.current = true;
    setSaving(true);
    try {
      const { error } = editingId
        ? await supabase
            .from("ai_drafts")
            .update({
              title: title.trim(),
              content,
              class_id: classId || null,
              subject_id: subjectId || null,
            })
            .eq("id", editingId)
        : await supabase.from("ai_drafts").insert({
            school_id: schoolId,
            kind: "lesson_notes",
            title: title.trim(),
            content,
            status: "Draft",
            class_id: classId || null,
            subject_id: subjectId || null,
          });
      if (error) {
        setMsg(`Could not save: ${error.message}`, "error");
        return;
      }
      setMsg(editingId ? "Lesson note draft updated." : "Lesson note draft saved.");
      cancelEdit();
      load();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card>
        <h2 className="mb-3 font-semibold">{editingId ? "Edit lesson note" : "New lesson note"}</h2>
        <p className="mb-3 text-xs text-slate-500">Saved as a draft you can edit later.</p>
        <form onSubmit={save} className="space-y-3">
          <div>
            <label className={labelCls}>Class</label>
            <select className={inputCls} value={classId} onChange={(e) => { setClassId(e.target.value); setSubjectId(""); }}>
              {myClasses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls}>Subject</label>
            <select className={inputCls} value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
              {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div><label className={labelCls}>Lesson title</label><input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} /></div>
          <div><label className={labelCls}>Topic</label><input className={inputCls} value={topic} onChange={(e) => setTopic(e.target.value)} /></div>
          <div><label className={labelCls}>Objectives (one per line)</label><textarea className={inputCls} rows={3} value={objectives} onChange={(e) => setObjectives(e.target.value)} /></div>
          <div className="flex flex-wrap gap-2">
            <button className={btnCls} disabled={saving}>
              {saving ? "Saving..." : editingId ? "Save changes" : "Save draft"}
            </button>
            {editingId && (
              <button type="button" className="rounded-lg border border-line px-4 py-2 text-sm font-semibold" onClick={cancelEdit} disabled={saving}>
                Cancel edit
              </button>
            )}
          </div>
        </form>
        <Toast message={msg || null} kind={msgKind} onDismiss={clearMsg} />
      </Card>
      <Card>
        <h2 className="mb-3 font-semibold">My lesson note drafts</h2>
        {drafts.length === 0 ? <p className="text-sm text-slate-500">No lesson notes yet.</p> : (
          <ul className="space-y-2 text-sm">
            {drafts.map((d) => (
              <li key={d.id} className="rounded-lg bg-mist px-3 py-2">
                <strong>{d.title}</strong> <span className="text-xs text-slate-500">- {d.status} - {new Date(d.created_at).toLocaleDateString()}</span>
                <p className="mt-1 whitespace-pre-wrap text-slate-600">{d.content}</p>
                <button
                  className="mt-1 text-xs font-semibold text-royal"
                  onClick={() => startEdit(d)}
                  disabled={saving}
                >
                  {editingId === d.id ? "Editing this draft" : "Edit"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- homework

function HomeworkSection({
  schoolId, teacherId, myClasses, subjectsOf, term,
}: {
  schoolId: string;
  teacherId: string;
  myClasses: ClassRow[];
  subjectsOf: (classId: string) => Subject[];
  term: Term | null;
}) {
  const [classId, setClassId] = useState(myClasses[0]?.id ?? "");
  const [subjectId, setSubjectId] = useState("");
  const [title, setTitle] = useState("");
  const [instructions, setInstructions] = useState("");
  const [due, setDue] = useState("");
  const [list, setList] = useState<{ id: string; title: string; instructions: string | null; due_date: string | null; status: string; class_id: string; subject_id: string | null }[]>([]);
  const [subjectsAll, setSubjectsAll] = useState<Record<string, string>>({});
  const { msg, msgKind, setMsg, clearMsg } = useToastMsg();
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const subjects = subjectsOf(classId);

  const load = async () => {
    const { data } = await supabase
      .from("homework_assignments")
      .select("*")
      .eq("school_id", schoolId)
      .in("class_id", myClasses.map((c) => c.id))
      .order("due_date", { ascending: true });
    setList((data as typeof list | null) ?? []);
    const { data: subs } = await supabase.from("subjects").select("id, name").eq("school_id", schoolId);
    const map: Record<string, string> = {};
    for (const r of (subs as { id: string; name: string }[] | null) ?? []) map[r.id] = r.name;
    setSubjectsAll(map);
  };
  useEffect(() => { if (myClasses.length > 0) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [schoolId, myClasses]);
  useEffect(() => {
    if (subjects.length > 0 && !subjectId) setSubjectId(subjects[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subjects]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    // Guard first, before any insert or notification, so a double
    // click cannot set the homework (or notify parents) twice.
    if (savingRef.current) return;
    if (!title.trim() || !classId) {
      setMsg("Please add a homework title and pick a class first.", "error");
      return;
    }
    if (!due) {
      setMsg("Please choose a due date - homework needs a due date so pupils know when to hand it in.", "error");
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const { error } = await supabase.from("homework_assignments").insert({
        school_id: schoolId,
        class_id: classId,
        subject_id: subjectId || null,
        teacher_id: teacherId,
        term_id: term?.id ?? null,
        title: title.trim(),
        instructions: instructions.trim() || null,
        due_date: due,
        status: "Active",
      });
      if (error) {
        setMsg(`Could not set homework: ${error.message}`, "error");
        return;
      }
      // In-portal notice to the pupils in the class and their
      // parents (migration 0026 helper, via the notify RPC).
      await notifyHomeworkGiven({
        school_id: schoolId,
        class_id: classId,
        subject_id: subjectId || null,
        teacher_id: teacherId,
        title: title.trim(),
        due_date: due,
      });
      setMsg("Homework set - pupils in the class will see it in their workspace.");
      setTitle(""); setInstructions(""); setDue("");
      load();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const archive = async (id: string) => {
    await supabase.from("homework_assignments").update({ status: "Archived" }).eq("id", id);
    load();
  };

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card>
        <h2 className="mb-3 font-semibold">Set homework</h2>
        <form onSubmit={add} noValidate className="space-y-3">
          <div>
            <label className={labelCls}>Class</label>
            <select className={inputCls} value={classId} onChange={(e) => { setClassId(e.target.value); setSubjectId(""); }}>
              {myClasses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls}>Subject</label>
            <select className={inputCls} value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
              <option value="">- General -</option>
              {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div><label className={labelCls}>Title</label><input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Maths exercise 4, questions 1–10" /></div>
          <div><label className={labelCls}>Instructions</label><textarea className={inputCls} rows={3} value={instructions} onChange={(e) => setInstructions(e.target.value)} /></div>
          <div><label className={labelCls}>Due date *</label><input type="date" required className={inputCls} value={due} onChange={(e) => setDue(e.target.value)} /></div>
          <button className={btnCls} disabled={saving}>{saving ? "Setting homework..." : "Set homework"}</button>
        </form>
        <Toast message={msg || null} kind={msgKind} onDismiss={clearMsg} />
      </Card>
      <Card>
        <h2 className="mb-3 font-semibold">Homework I have set</h2>
        {list.length === 0 ? <p className="text-sm text-slate-500">Nothing set yet.</p> : (
          <ul className="space-y-2 text-sm">
            {list.map((h) => (
              <li key={h.id} className="rounded-lg bg-mist px-3 py-2">
                <strong>{h.title}</strong>
                <span className="block text-xs text-slate-500">
                  {myClasses.find((c) => c.id === h.class_id)?.name ?? ""} · {h.subject_id ? subjectsAll[h.subject_id] ?? "" : "General"} · Due {h.due_date ?? "-"} · {h.status}
                </span>
                {h.instructions && <p className="mt-1 text-slate-600">{h.instructions}</p>}
                {h.status === "Active" && (
                  <button className="mt-1 text-xs font-semibold text-royal" onClick={() => archive(h.id)}>Archive</button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- CBT builder

function CbtBuilderSection({
  schoolId, myClasses, subjectsOf, subjectName,
}: {
  schoolId: string;
  myClasses: ClassRow[];
  subjectsOf: (classId: string) => Subject[];
  subjectName: (id: string | null) => string;
}) {
  const [classId, setClassId] = useState(myClasses[0]?.id ?? "");
  const [subjectId, setSubjectId] = useState("");
  const [title, setTitle] = useState("");
  const [minutes, setMinutes] = useState("20");
  const [tests, setTests] = useState<{ id: string; title: string; class_id: string; subject_id: string | null; time_limit_minutes: number | null; qcount: number }[]>([]);
  const [openTest, setOpenTest] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [opts, setOpts] = useState(["", "", "", ""]);
  const [correct, setCorrect] = useState(0);
  const { msg, msgKind, setMsg, clearMsg } = useToastMsg();
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const [addingQuestion, setAddingQuestion] = useState(false);
  const addingQuestionRef = useRef(false);
  const subjects = subjectsOf(classId);

  const load = async () => {
    const { data: t } = await supabase
      .from("cbt_tests")
      .select("*")
      .eq("school_id", schoolId)
      .in("class_id", myClasses.map((c) => c.id))
      .eq("mode", "Practice")
      .order("created_at", { ascending: false });
    const list = (t as { id: string; title: string; class_id: string; subject_id: string | null; time_limit_minutes: number | null }[] | null) ?? [];
    const withCounts = await Promise.all(list.map(async (x) => {
      const { count } = await supabase.from("cbt_questions").select("*", { count: "exact", head: true }).eq("test_id", x.id);
      return { ...x, qcount: count ?? 0 };
    }));
    setTests(withCounts);
  };
  useEffect(() => { if (myClasses.length > 0) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [schoolId, myClasses]);
  useEffect(() => {
    if (subjects.length > 0 && !subjectId) setSubjectId(subjects[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subjects]);

  const createTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingRef.current) return;
    if (!title.trim() || !classId) {
      setMsg("Please add a test title and pick a class first.", "error");
      return;
    }
    creatingRef.current = true;
    setCreating(true);
    try {
    const { data, error } = await supabase.from("cbt_tests").insert({
      school_id: schoolId,
      class_id: classId,
      subject_id: subjectId || null,
      title: title.trim(),
      time_limit_minutes: minutes.trim() ? Number(minutes) : null,
      mode: "Practice",
      status: "Published",
    }).select("id").single();
    if (error || !data) {
      setMsg(`Could not create the test: ${error?.message ?? "unknown error"}`, "error");
      return;
    }
    setMsg("Practice test published - add questions below.");
    setTitle("");
    setOpenTest((data as { id: string }).id);
    load();
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  const addQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addingQuestionRef.current) return;
    if (!openTest || !q.trim() || opts.some((o) => !o.trim())) {
      setMsg("Write the question and all four options first.", "error");
      return;
    }
    addingQuestionRef.current = true;
    setAddingQuestion(true);
    try {
      const { error } = await supabase.from("cbt_questions").insert({
        test_id: openTest,
        question: q.trim(),
        options: opts.map((o) => o.trim()),
        correct_index: correct,
        marks: 1,
      });
      if (error) {
        setMsg(`Could not add the question: ${error.message}`, "error");
        return;
      }
      setMsg("Question added.");
      setQ(""); setOpts(["", "", "", ""]); setCorrect(0);
      load();
    } finally {
      addingQuestionRef.current = false;
      setAddingQuestion(false);
    }
  };

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card>
        <h2 className="mb-3 font-semibold">New practice test</h2>
        <p className="mb-3 text-xs text-slate-500">Practice tests are auto-marked and never count as grades. Pupils see them in their CBT Practice tab.</p>
        <form onSubmit={createTest} className="space-y-3">
          <div>
            <label className={labelCls}>Class</label>
            <select className={inputCls} value={classId} onChange={(e) => { setClassId(e.target.value); setSubjectId(""); }}>
              {myClasses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls}>Subject</label>
            <select className={inputCls} value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
              <option value="">- General -</option>
              {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div><label className={labelCls}>Title</label><input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Fractions practice" /></div>
          <div><label className={labelCls}>Time limit (minutes, blank = none)</label><input className={inputCls} value={minutes} inputMode="numeric" onChange={(e) => setMinutes(e.target.value)} /></div>
          <button className={btnCls} disabled={creating}>{creating ? "Publishing..." : "Publish practice test"}</button>
        </form>
        <Toast message={msg || null} kind={msgKind} onDismiss={clearMsg} />
      </Card>
      <Card>
        <h2 className="mb-3 font-semibold">My practice tests</h2>
        {tests.length === 0 ? <p className="text-sm text-slate-500">No practice tests yet.</p> : (
          <ul className="space-y-2 text-sm">
            {tests.map((t) => (
              <li key={t.id} className="rounded-lg bg-mist px-3 py-2">
                <strong>{t.title}</strong>
                <span className="block text-xs text-slate-500">
                  {myClasses.find((c) => c.id === t.class_id)?.name ?? ""} · {subjectName(t.subject_id)} · {t.time_limit_minutes ? `${t.time_limit_minutes} min` : "No time limit"} · {t.qcount} question{t.qcount === 1 ? "" : "s"}
                </span>
                <button className="mt-1 text-xs font-semibold text-royal" onClick={() => setOpenTest(openTest === t.id ? null : t.id)}>
                  {openTest === t.id ? "Close" : "Add questions →"}
                </button>
                {openTest === t.id && (
                  <form onSubmit={addQuestion} className="mt-2 space-y-2 border-t border-line pt-2">
                    <input className={inputCls} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Question" />
                    {opts.map((o, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <input type="radio" name="correct" checked={correct === i} onChange={() => setCorrect(i)} aria-label={`Option ${i + 1} is correct`} />
                        <input className={inputCls} value={o} onChange={(e) => setOpts(opts.map((x, j) => (j === i ? e.target.value : x)))} placeholder={`Option ${i + 1}${i === correct ? " (correct)" : ""}`} />
                      </div>
                    ))}
                    <p className="text-xs text-slate-500">Tick the radio next to the correct answer.</p>
                    <button className={btnCls} disabled={addingQuestion}>{addingQuestion ? "Adding..." : "Add question"}</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- complaints list

function ComplaintList({
  schoolId, pupilLabels, refreshKey = 0,
}: {
  schoolId: string;
  pupilLabels: Record<string, string>;
  refreshKey?: number;
}) {
  const [rows, setRows] = useState<{ id: string; reference: string; subject: string | null; category: string; priority: string; status: string; student_id: string | null; created_at: string }[]>([]);
  useEffect(() => {
    (async () => {
      const { data } = await supabase
        .from("complaints")
        .select("id, reference, subject, category, priority, status, student_id, created_at")
        .eq("school_id", schoolId)
        .order("created_at", { ascending: false })
        .limit(20);
      setRows((data as typeof rows | null) ?? []);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schoolId, refreshKey]);
  // Teachers see the school's recent complaints here; resolving is
  // done by the school admin, and the status updates here.
  return (
    <Card>
      <h2 className="mb-3 font-semibold">Recent complaints in my classes</h2>
      {rows.length === 0 ? <p className="text-sm text-slate-500">No complaints yet.</p> : (
        <ul className="space-y-2 text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-mist px-3 py-2">
              <span>
                <strong>{r.subject ?? "(no subject)"}</strong>
                <span className="block text-xs text-slate-500">
                  {r.reference} · {r.category} · {r.priority}
                  {r.student_id ? ` · ${pupilLabels[r.student_id] ?? ""}` : ""} · {new Date(r.created_at).toLocaleDateString()}
                </span>
              </span>
              <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${r.priority === "Urgent" ? "bg-red-100 text-red-700" : "bg-white text-slate-600"}`}>
                {r.status}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-slate-400">Complaints are resolved by the school admin - the status updates here when they do.</p>
    </Card>
  );
}

// ---------------------------------------------------------------- AI assistant

function AiAssistantSection({
  schoolId, schoolSlug, myClasses, subjectsOf, pupilsOf, term, subjectName, className,
}: {
  schoolId: string;
  schoolSlug: string;
  myClasses: ClassRow[];
  subjectsOf: (classId: string) => Subject[];
  pupilsOf: (classId: string) => Student[];
  term: Term | null;
  subjectName: (id: string | null) => string;
  className: (id: string) => string;
}) {
  const [tool, setTool] = useState<"questions" | "report_comment" | "class_summary">("questions");
  const [classId, setClassId] = useState(myClasses[0]?.id ?? "");
  const [subjectId, setSubjectId] = useState("");
  const [topic, setTopic] = useState("");
  const [pupilId, setPupilId] = useState("");
  const [count, setCount] = useState("5");
  const [drafts, setDrafts] = useState<AiDraft[]>([]);
  const { msg, msgKind, setMsg, clearMsg } = useToastMsg();
  const [aiLive, setAiLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const subjects = subjectsOf(classId);
  const pupils = pupilsOf(classId);

  useEffect(() => { fetchAiLive().then(setAiLive); }, []);

  const load = async () => {
    const { data } = await supabase
      .from("ai_drafts")
      .select("*")
      .eq("school_id", schoolId)
      .in("kind", ["questions", "report_comment", "class_summary"])
      .order("created_at", { ascending: false })
      .limit(20);
    setDrafts((data as AiDraft[] | null) ?? []);
  };
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [schoolId]);
  useEffect(() => {
    if (subjects.length > 0 && !subjectId) setSubjectId(subjects[0].id);
    if (pupils.length > 0 && !pupilId) setPupilId(pupils[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subjects, pupils]);

  const saveDraft = async (kind: string, title: string, content: string, studentId: string | null) => {
    const { error } = await supabase.from("ai_drafts").insert({
      school_id: schoolId,
      kind,
      title,
      content,
      status: "Draft",
      class_id: classId || null,
      subject_id: subjectId || null,
      student_id: studentId,
    });
    setMsg(error ? `Could not save the draft: ${error.message}` : "Draft saved - review it below and approve it before using it.");
    load();
  };

  const approve = async (id: string) => {
    await supabase.from("ai_drafts").update({ status: "Approved" }).eq("id", id);
    load();
  };

  // Each tool builds its demo template (unchanged from before) plus the
  // prompt sent to live AI. The live reply replaces the template only
  // when the server has a key and the provider answers; otherwise the
  // demo draft is saved exactly as before.
  const generate = async () => {
    if (busy) return;
    const subj = subjectName(subjectId);
    const cls = className(classId);
    let title = "";
    let demoContent = "";
    let prompt = "";
    let context = "";
    let studentId: string | null = null;
    if (tool === "questions") {
      if (!topic.trim()) { setMsg("Enter a topic first."); return; }
      const n = Math.max(1, Math.min(10, Number(count) || 5));
      const lines = Array.from({ length: n }, (_, i) => `${i + 1}. [Replace with your own question ${i + 1} on ${topic.trim()} - e.g. “What is …?” / “Work out …” / “Explain why …”]`).join("\n");
      title = `Test questions: ${topic.trim()} (${cls} - ${subj})`;
      prompt = `Write ${n} test questions on "${topic.trim()}" for ${subj}, class ${cls}.`;
      context = `Class: ${cls}. Subject: ${subj}. Topic: ${topic.trim()}. Number of questions: ${n}.`;
      demoContent =
        `DRAFT - ${AI_NOTE}\n\nTopic: ${topic.trim()} (${cls}, ${subj})\n\n${lines}\n\nMarking: 1 mark each unless you change it. Check every question yourself before giving the test - this draft does not know your syllabus.`;
    } else if (tool === "report_comment") {
      if (!pupilId || !term) { setMsg("Pick a pupil - and the school needs a current term."); return; }
      const pupil = pupils.find((p) => p.id === pupilId);
      const { data } = await supabase
        .from("score_records")
        .select("test_score, assignment_score, exam_score")
        .eq("student_id", pupilId)
        .eq("subject_id", subjectId)
        .eq("term_id", term.id)
        .maybeSingle();
      const r = data as { test_score: number | null; assignment_score: number | null; exam_score: number | null } | null;
      const total = (r?.test_score ?? 0) + (r?.assignment_score ?? 0) + (r?.exam_score ?? 0);
      const has = !!r && (r.test_score !== null || r.assignment_score !== null || r.exam_score !== null);
      title = `Report comment: ${pupil ? `${pupil.first_name} ${pupil.last_name}` : ""} - ${subj}`;
      prompt = `Write a report-card comment for ${pupil ? `${pupil.first_name} ${pupil.last_name}` : "this pupil"} in ${subj}, ${term.session} ${term.name}.`;
      context = has
        ? `Pupil: ${pupil ? `${pupil.first_name} ${pupil.last_name}` : "Pupil"}. Subject: ${subj}. Term: ${term.session} - ${term.name}. Scores on record: Test ${r?.test_score ?? "-"}/20, Assignment ${r?.assignment_score ?? "-"}/10, Exam ${r?.exam_score ?? "-"}/70. Total ${total}/100 (grade ${gradeFor(total)}).`
        : `Pupil: ${pupil ? `${pupil.first_name} ${pupil.last_name}` : "Pupil"}. Subject: ${subj}. Term: ${term.session} - ${term.name}. No scores on record for this subject this term yet.`;
      demoContent =
        `DRAFT - ${AI_NOTE}\n\n${pupil ? `${pupil.first_name} ${pupil.last_name}` : "Pupil"} - ${subj} (${term.session}, ${term.name})\n\n${has ? `Scores on record: Test ${r?.test_score ?? "-"}/20, Assignment ${r?.assignment_score ?? "-"}/10, Exam ${r?.exam_score ?? "-"}/70. Total ${total}/100 (grade ${gradeFor(total)}). ${pupil?.first_name ?? "They"} ${plainGrade(total)} in ${subj} this term.` : `No scores on record for ${subj} this term yet - save scores first, then generate the comment again.`}\n\nTeacher: edit this comment in your own words before it goes on the report card. The scores themselves are never changed by a draft.`;
      studentId = pupilId;
    } else {
      // class_summary - from real scores
      if (!term) { setMsg("The school needs a current term first."); return; }
      const ids = pupils.map((p) => p.id);
      const { data } = await supabase
        .from("score_records")
        .select("student_id, test_score, assignment_score, exam_score")
        .eq("class_id", classId)
        .eq("subject_id", subjectId)
        .eq("term_id", term.id);
      const list = (data as { student_id: string; test_score: number | null; assignment_score: number | null; exam_score: number | null }[] | null) ?? [];
      const totals = list.map((r) => (r.test_score ?? 0) + (r.assignment_score ?? 0) + (r.exam_score ?? 0));
      const avg = totals.length > 0 ? totals.reduce((a, b) => a + b, 0) / totals.length : null;
      const passes = totals.filter((t) => t >= 40).length;
      title = `Class summary: ${cls} - ${subj} (${term.name})`;
      prompt = `Summarise how class ${cls} did in ${subj}, ${term.session} ${term.name}, for their teacher.`;
      context = avg === null
        ? `Class: ${cls}. Subject: ${subj}. Term: ${term.session} - ${term.name}. No scores saved for this class and subject yet.`
        : `Class: ${cls}. Subject: ${subj}. Term: ${term.session} - ${term.name}. ${list.length} pupil(s) scored. Class average ${avg.toFixed(1)}/100 (grade ${gradeFor(avg)}). ${passes} of ${list.length} scored 40 or above.`;
      demoContent =
        `DRAFT - ${AI_NOTE}\n\n${cls} - ${subj}, ${term.session} ${term.name}\n\n${avg === null ? "No scores saved for this class and subject yet." : `${list.length} pupil(s) scored. Class average ${avg.toFixed(1)}/100 (grade ${gradeFor(avg)}). ${passes} of ${list.length} scored 40 or above.`}\n\nNext steps for the teacher to decide: which pupils need extra help, and what to reteach before the next test.`;
    }
    setBusy(true);
    try {
      const ai = await requestAiDraft({ kind: tool, prompt, context });
      const content =
        ai.demo === false && ai.text
          ? `${AI_LIVE_DRAFT_PREFIX}\n\n${ai.text}`
          : demoContent;
      await saveDraft(tool, title, content, studentId);
      if (ai.demo === false && ai.text === null) {
        setMsg(`${ai.error} Demo draft saved below - review it before using it.`);
      }
    } finally {
      setBusy(false);
    }
  };

  const toolLabel: Record<string, string> = {
    questions: "Test / exam questions",
    report_comment: "Report comment (from real scores)",
    class_summary: "Class summary",
  };

  return (
    <div className="space-y-4">
      <Card>
        <div className="mb-1 flex items-center gap-2">
          <AiAvatar schoolId={schoolId} schoolSlug={schoolSlug} size={40} className={busy ? "dsv-avatar-bob" : ""} />
          <h2 className="font-semibold">AI Teacher Assistant</h2>
          {busy && <AiTypingDots />}
        </div>
        <p className="mb-3 text-sm text-slate-500">
          Three drafting tools. Every result is a <strong>draft</strong> - you review and approve it before anyone sees it, and it never changes a grade. {aiLive ? AI_LIVE_NOTE : AI_NOTE}
        </p>
        <div className="mb-3 flex flex-wrap gap-2">
          {(Object.keys(toolLabel) as (typeof tool)[]).map((k) => (
            <button key={k} onClick={() => setTool(k)} className={`rounded-full px-3 py-1.5 text-sm font-semibold ${tool === k ? "bg-royal text-white" : "border border-line bg-white text-slate-600"}`}>
              {toolLabel[k]}
            </button>
          ))}
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <label className={labelCls}>Class</label>
            <select className={inputCls} value={classId} onChange={(e) => { setClassId(e.target.value); setSubjectId(""); setPupilId(""); }}>
              {myClasses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls}>Subject</label>
            <select className={inputCls} value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
              {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          {tool === "questions" && (
            <div>
              <label className={labelCls}>Topic</label>
              <input className={inputCls} value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. Fractions" />
            </div>
          )}
          {tool === "questions" && (
            <div>
              <label className={labelCls}>How many questions?</label>
              <input className={inputCls} value={count} inputMode="numeric" onChange={(e) => setCount(e.target.value)} />
            </div>
          )}
          {tool === "report_comment" && (
            <div>
              <label className={labelCls}>Pupil</label>
              <select className={inputCls} value={pupilId} onChange={(e) => setPupilId(e.target.value)}>
                {pupils.map((p) => <option key={p.id} value={p.id}>{p.first_name} {p.last_name}</option>)}
              </select>
            </div>
          )}
        </div>
        <button className={`${btnCls} mt-3`} onClick={generate} disabled={busy}>{busy ? "Drafting..." : "Draft it"}</button>
        <Toast message={msg || null} kind={msgKind} onDismiss={clearMsg} />
      </Card>
      <Card>
        <h2 className="mb-3 font-semibold">My AI drafts</h2>
        {drafts.length === 0 ? <p className="text-sm text-slate-500">No drafts yet.</p> : (
          <ul className="space-y-2 text-sm">
            {drafts.map((d) => (
              <li key={d.id} className="rounded-lg bg-mist px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <strong>{d.title}</strong>
                  <span className="flex items-center gap-2">
                    <span className="text-xs text-slate-500">{toolLabel[d.kind] ?? d.kind} · {d.status}</span>
                    {d.status === "Draft" && (
                      <button className="rounded-full bg-royal px-2.5 py-1 text-xs font-bold text-white" onClick={() => approve(d.id)}>Approve</button>
                    )}
                  </span>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-slate-600">{d.content}</p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
