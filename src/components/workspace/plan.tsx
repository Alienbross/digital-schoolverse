"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import type { School } from "@/lib/types";
import { Card, PageHeader } from "@/components/ui";

/** In every plan: the core portal every school gets. */
const CORE_FEATURES = [
  "Foundation + Admin core - school setup, classes, subjects, students, teachers, parents",
  "Attendance - registers, term % per pupil",
  "Scores & Results - Test /20, Assignment /10, Exam /70, report cards, file upload",
  "Fees & Receipts - term bills, payments, balances, statements",
  "Complaints & Queries - structured intake, CMP tracking, resolve / reopen",
  "Homework & Timetable - per-class homework, weekly grid, copy week",
  "Messages & Announcements - audiences, drafts, two-way threads",
  "Online Admissions - ADM pipeline, enrol to student record",
];

/** Basic - free. One plan for the whole school. */
const BASIC = [
  "Ask the AI a question and get a plain answer",
  "Homework notice to pupils and parents",
  "Plain-words progress explainer for parents",
  "Evening reminder when a pupil has 4 assignments that day",
];

/** Premium - paid. */
const PREMIUM = [
  "Full AI assistant for teachers, parents, students and admin",
  "Student games (Maths, English and current affairs quizzes)",
  "Weekly and monthly summaries to parents",
];

/** Diamond - paid. Everything in Premium, plus: */
const DIAMOND = [
  "Custom report cards and multi-branch",
  "CBT and auto-marking",
  "Online fee payment",
  "Advanced analytics and at-risk flags",
];

const STILL_TO_DO = [
  "Live Paystack connection (needs Paystack account + keys)",
  "Live email (Resend) - absence notices, invite emails, sickbay alerts and the teacher digest send when RESEND_API_KEY is set (see .env.example); without it everything stays in-portal only",
];

const NOW_LIVE = [
  "Mother Board + role logins - Supabase Auth, profiles & invites, auth-based RLS (migration 0002), Light/Dark theme toggle",
  "Online Admissions - public apply form (/<slug>/admissions/apply) with admission form fee test checkout (ADM-PAY-…), document uploads (birth certificate, previous result, passport photo, other - private bucket, 5 MB, PDF/JPG/PNG), admin pipeline Submitted - Under review - Assessment - Offered / Rejected / Waitlisted - Enrolled, fee setting in School Setup (migration 0007)",
  "Teacher workspace (/<slug>/teacher) - Reminders (Today digest + count badge), My Classes, Attendance register, Scores & Results (Test /20, Assignment /10, Exam /70, Nigerian grades, class positions), Lesson Notes, Homework, Timetable, CBT practice-test builder, Messages, Complaints, AI Teacher Assistant (3 drafting tools, drafts only)",
  "Student workspace (/<slug>/student) - My Subjects, Homework, Timetable, My Results + report card, Attendance %, CBT Practice (timed, auto-marked, retakes, never counts as a grade), AI Study Tutor (practice questions from your own subjects, demo drafts), Help & Complaints with urgent bullying route",
  "Parent workspace (/<slug>/parent) - My Children, per-child attendance / results / homework / timetable, Fees & Receipts with test online checkout, Messages, Complaints 5-step wizard, AI Parent Helper (plain-language progress), Weekly Summaries",
  "Absence emails to parents - when a teacher marks a pupil Absent (or Late, as a milder notice) the parent gets an email notice (migration 0008, Resend via POST /api/email when RESEND_API_KEY is set); without a key the notices are labelled Queued - no live email provider yet and parents with no email on record are flagged Unreachable in the log",
  "Teacher reminders - a Reminders tab in the teacher workspace with a Today digest (overdue first, then due today, then due soon): registers not taken, scores not entered, homework and CBT tests coming due, complaints assigned to the teacher still open, weekly summaries not shared yet; a count badge on the tab and an attention strip above the tabs; the admin Overview shows per-teacher task counts (registers due today, subjects with scores still to enter). Read-only - reminders never change a grade, a register or a fee. The teacher can email themself today's digest from the tab (Resend via POST /api/email when RESEND_API_KEY is set)",
  "Student summary & profiling - a per-pupil Profile view (/<slug>/students/<id>/profile) that pulls attendance, scores, fees, homework, CBT, clinic, discipline, complaints, bus and weekly summaries into one analysed summary: strengths, concerns, suggested next steps, and a transparent behaviour score out of 100 with every deduction shown (discipline -10 each, absence -3 each, late -1 each, open complaint -5 each). Admin / owner see any pupil, class teachers see their own pupils, pupils see themselves, parents see a linked child only once the school shares the profile in-app (migration 0009, student_profile_shares). Share + download / print included. Read-only - the profile never changes a grade, an attendance mark or a fee",
  "Affective & psychomotor assessments - per pupil, per term, per class: teachers rate affective traits (Punctuality, Neatness, Honesty, Obedience, Attentiveness, Cooperation, Leadership) and psychomotor skills (Handwriting, Drawing, Craftwork, Sports and Games, ICT and Computer Use, Practical Skills) on a 1-5 scale (1 Poor, 2 Fair, 3 Good, 4 Very Good, 5 Excellent), plus a comment per domain. The trait lists are editable by the school admin in School Setup. Cognitive scores show read-only on the same screen and are never re-entered. Ratings flow into the collated report card, the student profile (and its strengths/concerns analysis) and the parent view; the Students register shows each pupil's domain averages. Teachers only rate classes they teach; admin rates any class (migration 0012)",
  "Role routing - after sign-in each role lands in its own workspace; scoped write access for the three roles (migration 0005)",
];

/** Single premium features the admin can switch on without taking a
 *  whole tier (migration 0032). Premium and Diamond already include
 *  both, so the switches are only live on Basic. */
function SingleFeatureSwitches({ school }: { school: School }) {
  const [games, setGames] = useState(school.feature_games === true);
  const [ai, setAi] = useState(school.feature_ai === true);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const included = school.plan === "Premium" || school.plan === "Diamond";

  const toggle = async (key: "feature_games" | "feature_ai", next: boolean) => {
    setBusy(true);
    setMsg("");
    const { error } = await supabase
      .from("schools")
      .update({ [key]: next })
      .eq("id", school.id);
    setBusy(false);
    if (error) {
      setMsg(`Could not save: ${error.message}`);
      return;
    }
    if (key === "feature_games") setGames(next);
    else setAi(next);
    setMsg(
      next
        ? `${key === "feature_games" ? "Student games" : "The full AI assistant"} switched on for your school.`
        : `${key === "feature_games" ? "Student games" : "The full AI assistant"} switched off.`,
    );
  };

  return (
    <Card>
      <h2 className="mb-1 font-semibold">Single premium features</h2>
      <p className="mb-3 text-sm text-slate-500">
        Switch on one premium feature without taking a whole tier. Your
        school is on the {school.plan} plan
        {included ? " - Premium and Diamond already include both features below." : "."}
      </p>
      <ul className="space-y-2 text-sm">
        <li className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={included || games}
            disabled={included || busy}
            onChange={(e) => toggle("feature_games", e.target.checked)}
            aria-label="Student games"
          />
          <span>
            <strong>Student games</strong> - Maths, English and current affairs quizzes
            {included ? " (included in your plan)" : ""}
          </span>
        </li>
        <li className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={included || ai}
            disabled={included || busy}
            onChange={(e) => toggle("feature_ai", e.target.checked)}
            aria-label="Full AI assistant"
          />
          <span>
            <strong>Full AI assistant</strong> - for teachers, parents, students and admin
            {included ? " (included in your plan)" : ""}
          </span>
        </li>
      </ul>
      {msg && <p className="mt-3 text-sm font-medium text-royal">{msg}</p>}
    </Card>
  );
}

export default function Plan() {
  const { schoolId, profile } = useAuth();
  const [school, setSchool] = useState<School | null>(null);
  const canManage =
    (profile?.role === "school_admin" || profile?.role === "platform_owner") &&
    !!schoolId;

  useEffect(() => {
    if (!canManage || !schoolId) return;
    (async () => {
      const { data } = await supabase
        .from("schools")
        .select("id, name, plan, feature_games, feature_ai")
        .eq("id", schoolId)
        .maybeSingle();
      setSchool((data as School | null) ?? null);
    })();
  }, [canManage, schoolId]);

  const tier = (title: string, list: string[], note?: string) => (
    <Card>
      <h2 className="mb-2 font-semibold">{title}</h2>
      {note && <p className="mb-2 text-sm text-slate-500">{note}</p>}
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {list.map((b) => <li key={b}>{b}</li>)}
      </ul>
    </Card>
  );

  return (
    <div>
      <PageHeader title="Plan & Roadmap" sub="What is live in this pilot build, what is already built in the Muse portal and still to port, and what still needs the user." />
      <div className="space-y-4">
        <Card>
          <h2 className="mb-2 font-semibold text-green-700">✓ Now live in this build</h2>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {NOW_LIVE.map((b) => <li key={b}>{b}</li>)}
          </ul>
        </Card>
        {tier("Core - in every plan", CORE_FEATURES)}
        <p className="-mt-2 text-xs text-slate-400">
          Note: the Foundation + Admin core is live, and Attendance, Scores,
          Fees, Complaints, Homework, Messages, CBT, weekly summaries and
          the Online Admissions pipeline now live in this build. A dedicated
          admin-side Attendance &amp; Scores overview is still to come.
        </p>
        {tier("Basic - free", BASIC, "One plan for the whole school. No prices - the free tier.")}
        {tier("Premium - paid", PREMIUM)}
        {tier("Diamond - paid", DIAMOND, "Everything in Premium, plus:")}
        {school && <SingleFeatureSwitches school={school} />}
        <Card>
          <h2 className="mb-2 font-semibold text-amber-700">○ Still needs the user / a decision</h2>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {STILL_TO_DO.map((b) => <li key={b}>{b}</li>)}
          </ul>
        </Card>
      </div>
    </div>
  );
}
