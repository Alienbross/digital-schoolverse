"use client";

import { useEffect, useState } from "react";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { useAuth, useCanManage } from "@/lib/auth";
import { LogoUploadField } from "@/components/school-logo";
import type { School, Term } from "@/lib/types";
import { TraitEditor } from "@/components/workspace/assessments";
import {
  btnCls,
  Card,
  ConfigBanner,
  inputCls,
  labelCls,
  PageHeader,
  Toast,
} from "@/components/ui";

export default function Setup() {
  const { schoolId, profile, loading: authLoading } = useAuth();
  const canManage = useCanManage();
  // No profile yet (Supabase not configured / not signed in) means the
  // old pilot behaviour; a signed-in teacher/student/parent is read-only.
  const readOnly = !!profile && !canManage;
  const [school, setSchool] = useState<School | null>(null);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [terms, setTerms] = useState<Term[]>([]);
  const [name, setName] = useState("");
  const [motto, setMotto] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [session, setSession] = useState("2026/2027");
  const [termName, setTermName] = useState("First Term");
  // Admission form fee (migration 0007).
  const [feeAmount, setFeeAmount] = useState("");
  const [feeRequired, setFeeRequired] = useState(false);
  // Day / boarding setup fees (migration 0033): unset until set.
  const [daySetupFee, setDaySetupFee] = useState("");
  const [boardingSetupFee, setBoardingSetupFee] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; kind: "success" | "error" } | null>(null);
  const showMsg = (text: string, kind: "success" | "error") => setMsg({ text, kind });

  const load = async () => {
    const schoolQuery = schoolId
      ? supabase.from("schools").select("*").eq("id", schoolId).single()
      : supabase
          .from("schools")
          .select("*")
          .order("created_at", { ascending: true })
          .limit(1)
          .single();
    const { data: s } = await schoolQuery;
    if (s) {
      setSchool(s);
      setName(s.name);
      setMotto(s.motto ?? "");
      setEmail(s.email ?? "");
      setPhone(s.phone ?? "");
      setLogoUrl(s.logo_url ?? null);
      setFeeAmount(s.admission_fee_amount != null ? String(s.admission_fee_amount) : "");
      setFeeRequired(!!s.admission_fee_required);
      setDaySetupFee(s.day_setup_fee != null && Number(s.day_setup_fee) > 0 ? String(s.day_setup_fee) : "");
      setBoardingSetupFee(s.boarding_setup_fee != null && Number(s.boarding_setup_fee) > 0 ? String(s.boarding_setup_fee) : "");
    }
    let termsQuery = supabase.from("terms").select("*").order("created_at", { ascending: true });
    if (schoolId) termsQuery = termsQuery.eq("school_id", schoolId);
    else if (s) termsQuery = termsQuery.eq("school_id", s.id);
    const { data: t } = await termsQuery;
    setTerms(t ?? []);
  };

  useEffect(() => {
    if (isSupabaseConfigured && !authLoading) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, schoolId]);

  const saveSchool = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setMsg(null);
    const payload = { name: name.trim(), motto: motto.trim() || null, email: email.trim() || null, phone: phone.trim() || null };
    const { error } = school
      ? await supabase.from("schools").update(payload).eq("id", school.id)
      : await supabase.from("schools").insert(payload);
    if (error) showMsg(`Could not save: ${error.message}`, "error");
    else showMsg("School profile saved.", "success");
    setBusy(false);
    load();
  };

  const addTerm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!school) {
      showMsg("Save the school profile first.", "error");
      return;
    }
    setBusy(true);
    const { error } = await supabase.from("terms").insert({
      school_id: school.id,
      session: session.trim(),
      name: termName.trim(),
      is_current: terms.length === 0,
    });
    if (error) showMsg(`Could not add term: ${error.message}`, "error");
    else showMsg("Term added.", "success");
    setBusy(false);
    load();
  };

  const setCurrent = async (id: string) => {
    if (!school) return;
    await supabase.from("terms").update({ is_current: false }).eq("school_id", school.id);
    await supabase.from("terms").update({ is_current: true }).eq("id", id);
    load();
  };

  // Registration phases (migration 0006): open teachers, then
  // students, then parents - or all three at once.
  const togglePhase = async (
    role: "teacher" | "student" | "parent",
    open: boolean,
  ) => {
    if (!school) return;
    setBusy(true);
    const { error } = await supabase
      .from("schools")
      .update({ [`reg_${role}_open`]: open })
      .eq("id", school.id);
    if (error) showMsg(`Could not change: ${error.message}`, "error");
    else
      showMsg(
        `${role[0].toUpperCase() + role.slice(1)} registration ${open ? "opened" : "closed"}.`,
        "success",
      );
    setBusy(false);
    load();
  };

  const openAllPhases = async () => {
    if (!school) return;
    setBusy(true);
    const { error } = await supabase
      .from("schools")
      .update({ reg_teacher_open: true, reg_student_open: true, reg_parent_open: true })
      .eq("id", school.id);
    if (error) showMsg(`Could not change: ${error.message}`, "error");
    else showMsg("All three registration phases opened.", "success");
    setBusy(false);
    load();
  };

  // Admission form fee (migration 0007): amount in naira + on/off.
  const saveFee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!school) return;
    const amount = Number(feeAmount);
    if (feeRequired && (!Number.isFinite(amount) || amount <= 0)) {
      showMsg("Enter a fee above ₦0, or switch the fee off for free applications.", "error");
      return;
    }
    setBusy(true);
    const { error } = await supabase
      .from("schools")
      .update({
        admission_fee_amount: feeRequired ? amount : 0,
        admission_fee_required: feeRequired,
      })
      .eq("id", school.id);
    if (error) showMsg(`Could not save the fee: ${error.message}`, "error");
    else
      showMsg(
        feeRequired
          ? `Admission form fee set - ₦${amount.toLocaleString()} per application (test checkout).`
          : "Admission form fee switched off - applications are free.",
        "success",
      );
    setBusy(false);
    load();
  };

  // Day / boarding setup fees (migration 0033): charged at
  // registration / admission, by pupil type. Blank = no fee set.
  const saveSetupFees = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!school) return;
    const day = daySetupFee.trim() === "" ? 0 : Number(daySetupFee);
    const boarding = boardingSetupFee.trim() === "" ? 0 : Number(boardingSetupFee);
    if (!Number.isFinite(day) || day < 0 || !Number.isFinite(boarding) || boarding < 0) {
      showMsg("Enter a setup fee of ₦0 or more, or leave it blank for no fee.", "error");
      return;
    }
    setBusy(true);
    const { error } = await supabase
      .from("schools")
      .update({ day_setup_fee: day, boarding_setup_fee: boarding })
      .eq("id", school.id);
    if (error) showMsg(`Could not save the setup fees: ${error.message}`, "error");
    else
      showMsg(
        "Setup fees saved - day pupils and boarding pupils are charged their own fee at registration.",
        "success",
      );
    setBusy(false);
    load();
  };

  // Weekly digest for parents (migration 0039): non-urgent parent
  // notifications wait for the weekly summary instead of alerting
  // straight away. Urgent alerts (sickbay, emergency, sent home)
  // always go straight away.
  const toggleDigest = async (on: boolean) => {
    if (!school) return;
    setBusy(true);
    const { error } = await supabase
      .from("schools")
      .update({ weekly_digest_enabled: on })
      .eq("id", school.id);
    if (error) showMsg(`Could not change: ${error.message}`, "error");
    else
      showMsg(
        on
          ? "Weekly summaries switched on - non-urgent parent notifications now wait for the weekly summary."
          : "Weekly summaries switched off - parents are notified straight away again.",
        "success",
      );
    setBusy(false);
    load();
  };

  return (
    <div>
      <ConfigBanner />
      <PageHeader title="School Setup" sub="School profile, sessions and terms." />
      {profile && !canManage && (
        <div className="mb-4 rounded-xl border border-skybrand/40 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Signed in as {profile.role.replace("_", " ")} - read-only view.
        </div>
      )}
      <Toast message={msg?.text ?? null} kind={msg?.kind} onDismiss={() => setMsg(null)} />
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-semibold">Registration phases</h2>
          <p className="mb-3 text-sm text-slate-500">
            Open registration in order - teachers first, then students, then
            parents - so pupils exist before parents link them. You can also
            open all three at once. A closed phase shows “not open yet” on
            its register page at{" "}
            <span className="font-semibold text-ink">
              /{school?.slug ?? "your-school"}/register
            </span>
            .
          </p>
          {school ? (
            <div className="space-y-2">
              {(["teacher", "student", "parent"] as const).map((role) => {
                const key = `reg_${role}_open` as const;
                const open = !!school[key];
                return (
                  <div key={role} className="flex items-center justify-between rounded-lg bg-mist px-3 py-2 text-sm">
                    <span>
                      <strong className="capitalize">{role}</strong> registration{" "}
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${open ? "bg-green-100 text-green-700" : "bg-slate-200 text-slate-600"}`}>
                        {open ? "Open" : "Closed"}
                      </span>
                    </span>
                    <button
                      className="font-semibold text-royal"
                      disabled={busy || readOnly}
                      onClick={() => togglePhase(role, !open)}
                    >
                      {open ? "Close" : "Open"}
                    </button>
                  </div>
                );
              })}
              <button
                className="mt-1 rounded-lg border border-line px-4 py-2 text-sm font-semibold"
                disabled={busy || readOnly}
                onClick={openAllPhases}
              >
                Open all three phases
              </button>
              <p className="text-xs text-slate-400">
                Pending accounts are decided under Registration &amp; Approvals
                in the sidebar.
              </p>
            </div>
          ) : (
            <p className="text-sm text-slate-500">Save the school profile first.</p>
          )}
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">School profile</h2>
          {school ? (
            <div className="mb-4">
              <LogoUploadField
                schoolId={school.id}
                schoolName={school.name}
                currentUrl={logoUrl}
                disabled={readOnly}
                onChanged={(url) => {
                  setLogoUrl(url);
                  load();
                }}
              />
            </div>
          ) : (
            <p className="mb-4 text-sm text-slate-500">
              Save the school profile first, then you can upload the logo.
            </p>
          )}
          <form onSubmit={saveSchool} className="space-y-3">
            <div><label className={labelCls}>School name</label><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Greenfield Academy" /></div>
            <div><label className={labelCls}>Motto</label><input className={inputCls} value={motto} onChange={(e) => setMotto(e.target.value)} /></div>
            <div><label className={labelCls}>Email</label><input className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} /></div>
            <div><label className={labelCls}>Phone</label><input className={inputCls} value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
            <button className={btnCls} disabled={busy || !isSupabaseConfigured || readOnly}>Save school</button>
          </form>
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">Assessment traits &amp; skills</h2>
          {school ? (
            <TraitEditor schoolId={school.id} readOnly={readOnly} />
          ) : (
            <p className="text-sm text-slate-500">Save the school profile first.</p>
          )}
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">Admission form fee</h2>
          <p className="mb-3 text-sm text-slate-500">
            What applicants pay for the admission form, at{" "}
            <span className="font-semibold text-ink">
              /{school?.slug ?? "your-school"}/admissions/apply
            </span>
            . The checkout there is a test checkout - no real money moves.
          </p>
          {school ? (
            <div>
              <p className="mb-3 rounded-lg bg-mist px-3 py-2 text-sm">
                Current setting:{" "}
                <strong>
                  {school.admission_fee_required && Number(school.admission_fee_amount ?? 0) > 0
                    ? `Fee on - ₦${Number(school.admission_fee_amount).toLocaleString()} per application`
                    : "Fee off - applications are free"}
                </strong>
              </p>
              <form onSubmit={saveFee} className="space-y-3">
                <div>
                  <label className={labelCls}>Fee amount (₦)</label>
                  <input
                    className={inputCls}
                    value={feeAmount}
                    inputMode="numeric"
                    onChange={(e) => setFeeAmount(e.target.value)}
                    placeholder="e.g. 5000"
                    disabled={readOnly || !feeRequired}
                  />
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={feeRequired}
                    onChange={(e) => setFeeRequired(e.target.checked)}
                    disabled={readOnly}
                  />
                  Charge an admission form fee
                </label>
                <button className={btnCls} disabled={busy || readOnly}>Save fee setting</button>
              </form>
            </div>
          ) : (
            <p className="text-sm text-slate-500">Save the school profile first.</p>
          )}
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">Day and boarding setup fees</h2>
          <p className="mb-3 text-sm text-slate-500">
            What a new pupil pays at registration, by pupil type - a day
            pupil pays the day fee, a boarding pupil pays the boarding
            fee. Leave a fee blank for no fee. Both start unset.
          </p>
          {school ? (
            <div>
              <p className="mb-3 rounded-lg bg-mist px-3 py-2 text-sm">
                Current setting:{" "}
                <strong>
                  Day - {Number(school.day_setup_fee ?? 0) > 0 ? `₦${Number(school.day_setup_fee).toLocaleString()}` : "no fee set"} · Boarding - {Number(school.boarding_setup_fee ?? 0) > 0 ? `₦${Number(school.boarding_setup_fee).toLocaleString()}` : "no fee set"}
                </strong>
              </p>
              <form onSubmit={saveSetupFees} className="space-y-3">
                <div>
                  <label className={labelCls}>Day pupil setup fee (₦)</label>
                  <input className={inputCls} value={daySetupFee} inputMode="numeric" onChange={(e) => setDaySetupFee(e.target.value)} placeholder="e.g. 10000" disabled={readOnly} />
                </div>
                <div>
                  <label className={labelCls}>Boarding pupil setup fee (₦)</label>
                  <input className={inputCls} value={boardingSetupFee} inputMode="numeric" onChange={(e) => setBoardingSetupFee(e.target.value)} placeholder="e.g. 25000" disabled={readOnly} />
                </div>
                <button className={btnCls} disabled={busy || readOnly}>Save setup fees</button>
              </form>
            </div>
          ) : (
            <p className="text-sm text-slate-500">Save the school profile first.</p>
          )}
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">Weekly summaries for parents</h2>
          <p className="mb-3 text-sm text-slate-500">
            When this is on, parents get one weekly summary instead of a
            notification for everything teachers record. Only urgent
            things - sickbay, emergency, sent home - notify parents
            straight away.
          </p>
          {school ? (
            <div className="flex items-center justify-between rounded-lg bg-mist px-3 py-2 text-sm">
              <span>
                Weekly summaries{" "}
                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${school.weekly_digest_enabled !== false ? "bg-green-100 text-green-700" : "bg-slate-200 text-slate-600"}`}>
                  {school.weekly_digest_enabled !== false ? "On" : "Off"}
                </span>
              </span>
              <button
                className="font-semibold text-royal"
                disabled={busy || readOnly}
                onClick={() => toggleDigest(school.weekly_digest_enabled === false)}
              >
                {school.weekly_digest_enabled !== false ? "Switch off" : "Switch on"}
              </button>
            </div>
          ) : (
            <p className="text-sm text-slate-500">Save the school profile first.</p>
          )}
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">Sessions &amp; terms</h2>
          <form onSubmit={addTerm} className="mb-4 flex gap-2">
            <input className={inputCls} value={session} onChange={(e) => setSession(e.target.value)} placeholder="2026/2027" />
            <input className={inputCls} value={termName} onChange={(e) => setTermName(e.target.value)} placeholder="First Term" />
            <button className={btnCls} disabled={busy || !isSupabaseConfigured || readOnly}>Add</button>
          </form>
          <ul className="space-y-2 text-sm">
            {terms.map((t) => (
              <li key={t.id} className="flex items-center justify-between rounded-lg bg-mist px-3 py-2">
                <span>{t.session} - {t.name} {t.is_current && <span className="ml-1 rounded bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-700">Current</span>}</span>
                {!t.is_current && (
                  <button className="font-semibold text-royal" onClick={() => setCurrent(t.id)}>Set current</button>
                )}
              </li>
            ))}
            {terms.length === 0 && <li className="text-slate-400">No terms yet.</li>}
          </ul>
        </Card>
      </div>
    </div>
  );
}
