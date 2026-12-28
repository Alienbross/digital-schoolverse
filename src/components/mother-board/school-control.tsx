"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { createAuthUserForInvite, createInvite, inviteLink, sendInviteEmail } from "@/lib/invites";
import { schoolPath, slugify, slugProblem } from "@/lib/slug";
import type { Parent, Role, School, SchoolInvite, Student, Teacher } from "@/lib/types";
import { schoolCounts } from "@/lib/mother-board";
import { LogoUploadField, SchoolLogo } from "@/components/school-logo";
import { AiAvatarPicker } from "@/components/ai-avatar";
import { PrimaryColorField } from "@/components/primary-color-picker";
import {
  DEFAULT_PRIMARY_COLOR,
  effectivePrimaryColor,
  extractPrimaryColorFromUrl,
  isValidHexColor,
  normalizeHexColor,
  notifyBrandingChanged,
  primaryColorLabel,
} from "@/lib/branding";
import PasswordInput from "@/components/password-input";
import { fetchStaffSettings, isStaffAttendanceMissing, STAFF_ATTENDANCE_MIGRATION_MSG, type StaffAttendanceSettings } from "@/lib/staff-attendance";
import { btnCls, Card, inputCls, labelCls } from "@/components/ui";

const ROLES: Role[] = ["school_admin", "teacher", "student", "parent"];

/** The school control page, shared by the platform owner and by
 *  managers. managerView hides the owner-only controls (AI avatar,
 *  primary colour, web address) - a manager keeps the login,
 *  invites and registers for their assigned schools only. Real
 *  enforcement is RLS (migration 0047); this only hides buttons. */
export function SchoolControlContent({
  schoolId,
  managerView = false,
}: {
  schoolId: string;
  managerView?: boolean;
}) {
  const { user } = useAuth();
  const [school, setSchool] = useState<School | null>(null);
  const [counts, setCounts] = useState({ students: 0, teachers: 0, parents: 0, openComplaints: 0 });
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [parents, setParents] = useState<Parent[]>([]);
  const [invites, setInvites] = useState<SchoolInvite[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("teacher");
  const [linkId, setLinkId] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [inviteUrl, setInviteUrl] = useState("");
  const [slugEdit, setSlugEdit] = useState("");
  const [colorHex, setColorHex] = useState(DEFAULT_PRIMARY_COLOR);
  const [copied, setCopied] = useState(false);
  // School login card: creating the admin login when the school has
  // none yet (email + first password, same flow as school creation).
  const [adminEmail, setAdminEmail] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);

  // The school admin's login: the latest school_admin invite for
  // this school, whatever its status. Passwords are never stored and
  // never shown - the owner resets one by email instead.
  const adminInvite = invites
    .filter((inv) => inv.role === "school_admin")
    .sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at))[0];
  const adminLoginUrl = school?.slug ? `${typeof window !== "undefined" ? window.location.origin : ""}${schoolPath(school.slug)}/login` : "";

  const schoolUrl = school?.slug
    ? `${typeof window !== "undefined" ? window.location.origin : ""}${schoolPath(school.slug)}`
    : "";

  const saveSlug = async () => {
    if (!school) return;
    const cleanSlug = slugify(slugEdit.trim());
    const problem = slugProblem(cleanSlug);
    if (problem) {
      setMsg(`Could not save short name: ${problem}`);
      return;
    }
    const { error } = await supabase
      .from("schools")
      .update({ slug: cleanSlug })
      .eq("id", school.id);
    if (error) {
      const taken =
        (error as { code?: string } | null)?.code === "23505" ||
        (error.message ?? "").toLowerCase().includes("duplicate");
      setMsg(
        taken
          ? `Could not save short name: "${cleanSlug}" is already taken - try another.`
          : `Could not save short name: ${error.message}`,
      );
      return;
    }
    setMsg(`${school.name} now lives at ${schoolPath(cleanSlug)}.`);
    load();
  };

  const load = async () => {
    const { data: s } = await supabase.from("schools").select("*").eq("id", schoolId).single();
    if (!s) return;
    setSchool(s as School);
    setColorHex(effectivePrimaryColor(s as School));
    setCounts(await schoolCounts(schoolId));
    const { data: t } = await supabase.from("teachers").select("*").eq("school_id", schoolId).order("last_name");
    setTeachers((t as Teacher[]) ?? []);
    const { data: st } = await supabase.from("students").select("*").eq("school_id", schoolId).order("last_name");
    setStudents((st as Student[]) ?? []);
    const { data: p } = await supabase.from("parents").select("*").eq("school_id", schoolId).order("last_name");
    setParents((p as Parent[]) ?? []);
    const { data: inv } = await supabase.from("invites").select("*").eq("school_id", schoolId).order("created_at", { ascending: false });
    setInvites((inv as SchoolInvite[]) ?? []);
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schoolId]);

  const generateLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!school || !email.trim()) return;
    setBusy(true);
    setMsg("");
    setInviteUrl("");
    const res = await createInvite({
      email: email.trim(),
      role,
      schoolId: school.id,
      schoolName: school.name,
      createdBy: user?.id ?? null,
      teacherId: role === "teacher" ? linkId || null : null,
      studentId: role === "student" ? linkId || null : null,
      parentId: role === "parent" ? linkId || null : null,
    });
    if (!res.invite) {
      setMsg(`Could not create invite: ${res.error}`);
      setBusy(false);
      return;
    }
    const link = inviteLink(res.invite.token, school.slug);
    setInviteUrl(link);
    // Live email on top of the link: with no key configured this
    // sends nothing and the link below is shared by hand, as before.
    const emailed = await sendInviteEmail({
      email: email.trim(),
      schoolName: school.name,
      role,
      link,
    });
    setMsg(
      emailed.sent
        ? `Login invite created for ${email.trim()} (${role.replace("_", " ")}). Invite email sent - the link is also shown below.`
        : `Login invite created for ${email.trim()} (${role.replace("_", " ")}). Share the link below.`,
    );
    setEmail("");
    setLinkId("");
    setBusy(false);
    load();
  };

  const revokeInvite = async (inv: SchoolInvite) => {
    const { error } = await supabase.from("invites").update({ status: "Revoked" }).eq("id", inv.id);
    setMsg(error ? `Could not revoke: ${error.message}` : "Invite revoked.");
    load();
  };

  /** Send the admin a password-reset email (Supabase sends it, so it
   *  arrives even though live app email is not connected yet). The
   *  link lands on /reset-password, where they choose a new password. */
  const resetAdminPassword = async () => {
    if (!adminInvite) return;
    setLoginBusy(true);
    const { error } = await supabase.auth.resetPasswordForEmail(adminInvite.email, {
      redirectTo: `${window.location.origin}/reset-password`,
    });
    setMsg(
      error
        ? `Could not send reset: ${error.message}`
        : `Password-reset email sent to ${adminInvite.email}.`,
    );
    setLoginBusy(false);
  };

  /** Create the admin login for a school that has none yet: the auth
   *  account with the password set here, plus the invite (same flow
   *  as school creation, migrations 0041-0042). */
  const createAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!school || !adminEmail.trim()) return;
    const pw = adminPassword.trim();
    if (pw && pw.length < 8) {
      setMsg("The admin password needs at least 8 characters - or leave it blank and the admin sets their own password from the invite link.");
      return;
    }
    setLoginBusy(true);
    setMsg("");
    let authReady = false;
    if (pw) {
      const created = await createAuthUserForInvite({ email: adminEmail.trim(), password: pw });
      if (created.ok) {
        authReady = true;
      } else {
        setMsg(`Could not create the admin login: ${created.error} - the admin sets a password from the invite link instead.`);
      }
    }
    const res = await createInvite({
      email: adminEmail.trim(),
      role: "school_admin",
      schoolId: school.id,
      schoolName: school.name,
      createdBy: user?.id ?? null,
      authCreated: authReady,
    });
    if (!res.invite) {
      setMsg(`Could not create the admin invite: ${res.error}`);
      setLoginBusy(false);
      return;
    }
    const link = inviteLink(res.invite.token, school.slug);
    setInviteUrl(link);
    setMsg(
      authReady
        ? `Admin login created for ${adminEmail.trim()} - share the link below AND the password you set with the admin yourself.`
        : `Admin invite created for ${adminEmail.trim()} - share the link below with the admin yourself; they set a password from it.`,
    );
    setAdminEmail("");
    setAdminPassword("");
    setLoginBusy(false);
    load();
  };

  const savePickedColor = async () => {
    if (!school) return;
    const color = normalizeHexColor(colorHex);
    if (!color) {
      setMsg("Pick a valid colour, e.g. #1D4ED8.");
      return;
    }
    const { error } = await supabase
      .from("schools")
      .update({ primary_color: color, primary_color_source: "manual" })
      .eq("id", school.id);
    setMsg(
      error
        ? `Could not save the colour: ${error.message}`
        : `Portal colour set to ${color} - it now colours buttons, links and the active menu item.`,
    );
    notifyBrandingChanged();
    load();
  };

  const applyLogoColor = async () => {
    if (!school) return;
    let color = normalizeHexColor(school.logo_color);
    if (!color && school.logo_url) {
      color = await extractPrimaryColorFromUrl(school.logo_url);
    }
    if (!color) {
      setMsg("No colour could be read from the logo - upload the logo again or pick a colour below.");
      return;
    }
    const { error } = await supabase
      .from("schools")
      .update({ primary_color: color, logo_color: color, primary_color_source: "logo" })
      .eq("id", school.id);
    setMsg(
      error
        ? `Could not save the colour: ${error.message}`
        : `Portal colour set to the logo colour ${color}.`,
    );
    notifyBrandingChanged();
    load();
  };

  const resetDefaultColor = async () => {
    if (!school) return;
    const { error } = await supabase
      .from("schools")
      .update({ primary_color: null, primary_color_source: null })
      .eq("id", school.id);
    setMsg(
      error
        ? `Could not reset the colour: ${error.message}`
        : "Portal colour reset to the default Royal Blue.",
    );
    notifyBrandingChanged();
    load();
  };

  const saveAvatar = async (avatar: string) => {
    if (!school) return;
    const { error } = await supabase
      .from("schools")
      .update({ ai_avatar: avatar })
      .eq("id", school.id);
    setMsg(error ? `Could not save AI avatar: ${error.message}` : `${school.name} now uses the ${avatar} AI avatar.`);
    load();
  };

  const linkOptions =
    role === "teacher"
      ? teachers.map((t) => ({ id: t.id, label: `${t.first_name} ${t.last_name}` }))
      : role === "student"
        ? students.map((s) => ({ id: s.id, label: `${s.first_name} ${s.last_name} (${s.admission_no})` }))
        : role === "parent"
          ? parents.map((p) => ({ id: p.id, label: `${p.first_name} ${p.last_name}` }))
          : [];

  if (!school) return <p className="text-sm text-slate-500">Loading school…</p>;

  return (
    <div>
      <p className="mb-4 text-sm">
        <Link href="/mother-board/schools" className="font-semibold text-royal">← All schools</Link>
      </p>
      <h2 className="mb-1 flex items-center gap-3 text-xl font-bold text-ink">
        <SchoolLogo name={school.name} logoUrl={school.logo_url} size={44} />
        {school.name}
      </h2>
      <p className="mb-4 text-sm text-slate-500">
        {school.plan} plan · {school.status} · {counts.students} pupils · {counts.teachers} teachers ·{" "}
        {counts.parents} parents · {counts.openComplaints} open complaints
      </p>
      <p className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        {school.slug ? (
          <>
            <Link href={schoolPath(school.slug)} className="break-all font-mono font-semibold text-royal">
              {schoolUrl.replace(/^https?:\/\//, "")}
            </Link>
            <button
              className="text-xs font-semibold text-royal"
              onClick={async () => {
                try {
                  await navigator.clipboard?.writeText(schoolUrl);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                } catch { /* ignore */ }
              }}
            >
              {copied ? "Copied ✓" : "Copy link"}
            </button>
            <Link href={schoolPath(school.slug)} className="text-xs font-semibold text-royal">
              Open portal →
            </Link>
          </>
        ) : (
          <span className="text-slate-400">No web address yet - set a short name below.</span>
        )}
      </p>
      {msg && <p className="mb-4 text-sm font-medium text-royal">{msg}</p>}
      {inviteUrl && (
        <Card>
          <h2 className="mb-2 font-semibold">Invite link - share it</h2>
          <p className="mb-2 break-all rounded-lg bg-mist px-3 py-2 font-mono text-xs">{inviteUrl}</p>
          <button className="text-sm font-semibold text-royal" onClick={() => navigator.clipboard?.writeText(inviteUrl)}>
            Copy link
          </button>
        </Card>
      )}

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-semibold">School login</h2>
          {adminInvite ? (
            <div className="space-y-2 text-sm">
              <p>
                Admin email: <strong>{adminInvite.email}</strong>
              </p>
              <p>
                Invite: <strong>{adminInvite.status}</strong>
                {adminInvite.auth_created ? " · login ready (password set at creation)" : " · admin sets a password from the link"}
                {adminInvite.accepted_at ? ` · accepted ${new Date(adminInvite.accepted_at).toLocaleDateString()}` : ""}
              </p>
              <p>
                Sign-in page:{" "}
                {adminLoginUrl ? (
                  <span className="break-all font-mono text-xs text-royal">{adminLoginUrl}</span>
                ) : (
                  <span className="text-slate-400">No web address yet.</span>
                )}
              </p>
              <p className="flex flex-wrap items-center gap-2">
                <span className="text-slate-500">Invite link:</span>
                <span className="break-all font-mono text-xs text-royal">
                  {inviteLink(adminInvite.token, school.slug)}
                </span>
                <button
                  className="font-semibold text-royal"
                  onClick={() => navigator.clipboard?.writeText(inviteLink(adminInvite.token, school.slug))}
                >
                  Copy invite link
                </button>
              </p>
              <p className="text-xs text-slate-400">
                Passwords are never stored and never shown here. If the
                admin cannot sign in, send them a reset link instead.
              </p>
              <div className="flex flex-wrap gap-2">
                <button className={btnCls} disabled={loginBusy} onClick={() => void resetAdminPassword()}>
                  Send password reset email
                </button>
                {adminInvite.status === "Pending" && (
                  <button
                    className="rounded-lg border border-line px-4 py-2 text-sm font-semibold text-red-600"
                    onClick={() => void revokeInvite(adminInvite)}
                  >
                    Revoke invite
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div>
              <p className="mb-3 text-sm text-slate-500">
                No admin login yet for this school. Create one here - the
                admin signs in with the email and password you set.
              </p>
              <form onSubmit={createAdminLogin} className="space-y-3">
                <div>
                  <label className={labelCls}>Admin email</label>
                  <input
                    className={inputCls}
                    type="email"
                    value={adminEmail}
                    onChange={(e) => setAdminEmail(e.target.value)}
                    placeholder="admin@school.com"
                  />
                </div>
                <div>
                  <label className={labelCls}>Admin password (optional - their first password)</label>
                  <PasswordInput
                    value={adminPassword}
                    onChange={setAdminPassword}
                    autoComplete="new-password"
                    placeholder="At least 8 characters"
                  />
                  <p className="mt-1 text-xs text-slate-400">
                    Leave it blank and the admin chooses a password from
                    the invite link instead.
                  </p>
                </div>
                <button className={btnCls} disabled={loginBusy}>
                  Create admin login
                </button>
              </form>
            </div>
          )}
        </Card>
        {!managerView && (
        <>
        <Card>
          <h2 className="mb-3 font-semibold">AI avatar</h2>
          <AiAvatarPicker value={school.ai_avatar} onChange={(id) => void saveAvatar(id)} />
          <p className="mt-2 text-xs text-slate-400">
            The icon users in this school see on the AI assistant. Each
            school has its own, so every client feels unique. Only you
            can change it, here on the Mother Board - the school admin
            cannot.
          </p>
        </Card>
        <StaffAttendanceRadiusCard schoolId={school.id} schoolName={school.name} onMsg={setMsg} />
        <Card>
          <h2 className="mb-3 font-semibold">Primary colour</h2>
          <p className="mb-3 flex items-center gap-2 rounded-lg bg-mist px-3 py-2 text-sm">
            <span
              className="inline-block h-6 w-6 shrink-0 rounded-full border border-line"
              style={{ backgroundColor: effectivePrimaryColor(school) }}
              aria-label={`Current portal colour ${effectivePrimaryColor(school)}`}
            />
            <span>
              Current: <strong>{effectivePrimaryColor(school)}</strong>{" "}
              - {primaryColorLabel(school)}
            </span>
          </p>
          <PrimaryColorField hex={colorHex} onHexChange={setColorHex} />
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className={btnCls}
              disabled={!isValidHexColor(colorHex)}
              onClick={() => void savePickedColor()}
            >
              Save colour
            </button>
            <button
              type="button"
              className="rounded-lg border border-line px-4 py-2 text-sm font-semibold disabled:opacity-50"
              disabled={!school.logo_color && !school.logo_url}
              onClick={() => void applyLogoColor()}
            >
              Use logo colour
            </button>
            <button
              type="button"
              className="rounded-lg border border-line px-4 py-2 text-sm font-semibold"
              onClick={() => void resetDefaultColor()}
            >
              Reset to default Royal Blue
            </button>
          </div>
          <p className="mt-2 text-xs text-slate-400">
            Sets the school portal colour to match its logo. Only you can
            set it here, on the Mother Board - the school admin cannot
            change the portal colour.
          </p>
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">School logo</h2>
          <LogoUploadField
            schoolId={school.id}
            schoolName={school.name}
            currentUrl={school.logo_url}
            onChanged={() => load()}
          />
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">Web address (short name)</h2>
          <div className="flex items-center gap-1">
            <span className="shrink-0 text-xs text-slate-400">…/ </span>
            <input
              className={inputCls}
              value={slugEdit || school.slug || ""}
              onChange={(e) => setSlugEdit(e.target.value.toLowerCase())}
              placeholder="greenfield"
            />
          </div>
          <p className="mt-2 text-xs text-slate-400">
            Lowercase letters, numbers and hyphens only. Changing it moves
            the school&apos;s address - old links stop working, so tell the
            school.
          </p>
          <button className={`${btnCls} mt-3`} onClick={saveSlug}>
            Save short name
          </button>
        </Card>
        </>
        )}
        <Card>
          <h2 className="mb-3 font-semibold">Generate a login for this school</h2>
          <form onSubmit={generateLogin} className="space-y-3">
            <div><label className={labelCls}>Email</label><input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="person@school.com" /></div>
            <div><label className={labelCls}>Role</label>
              <select className={inputCls} value={role} onChange={(e) => { setRole(e.target.value as Role); setLinkId(""); }}>
                {ROLES.map((r) => <option key={r} value={r}>{r.replace("_", " ")}</option>)}
              </select></div>
            {linkOptions.length > 0 && (
              <div><label className={labelCls}>Link to existing record (optional)</label>
                <select className={inputCls} value={linkId} onChange={(e) => setLinkId(e.target.value)}>
                  <option value="">- No link -</option>
                  {linkOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                </select></div>
            )}
            <button className={btnCls} disabled={busy}>Generate login invite</button>
          </form>
          <p className="mt-3 text-xs text-slate-400">
            The person opens the link, sets a password, and logs in with this
            role for this school only. No email is sent yet.
          </p>
        </Card>

        <Card>
          <h2 className="mb-3 font-semibold">Invites for this school ({invites.length})</h2>
          <ul className="space-y-2 text-sm">
            {invites.map((inv) => (
              <li key={inv.id} className="flex items-center justify-between rounded-lg bg-mist px-3 py-2">
                <span>
                  <strong>{inv.email}</strong> · {inv.role.replace("_", " ")}
                  <span className="block text-xs text-slate-500">{inv.status} · expires {new Date(inv.expires_at).toLocaleDateString()}</span>
                </span>
                {inv.status === "Pending" && (
                  <button className="font-semibold text-red-600" onClick={() => revokeInvite(inv)}>Revoke</button>
                )}
              </li>
            ))}
            {invites.length === 0 && <li className="text-slate-400">No invites yet.</li>}
          </ul>
        </Card>

        <Card>
          <h2 className="mb-3 font-semibold">Teachers ({teachers.length})</h2>
          <ul className="space-y-1 text-sm">
            {teachers.map((t) => <li key={t.id}>{t.first_name} {t.last_name} · {t.role}</li>)}
            {teachers.length === 0 && <li className="text-slate-400">None yet.</li>}
          </ul>
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">Pupils ({students.length}) · Parents ({parents.length})</h2>
          <ul className="space-y-1 text-sm">
            {students.slice(0, 10).map((s) => <li key={s.id}>{s.first_name} {s.last_name} · {s.admission_no}</li>)}
            {students.length > 10 && <li className="text-slate-400">…and {students.length - 10} more.</li>}
            {students.length === 0 && <li className="text-slate-400">No pupils yet.</li>}
          </ul>
          <p className="mt-3 text-xs text-slate-500">
            Full registers live in the school workspace (sidebar, pick this
            school under “View school workspace as”).
          </p>
        </Card>
      </div>
    </div>
  );
}

/** Mother Board (platform owner only - rendered inside the
 *  !managerView block): set this school's staff-attendance
 *  clock-in radius, e.g. a bigger compound needs more than the
 *  200 m default. Same settings row the school admin edits under
 *  Staff Attendance - last writer wins, both places show the
 *  current value. RLS (migration 0056) allows the platform owner
 *  to insert/update settings for any school. Before 0056 runs,
 *  says so plainly. */
function StaffAttendanceRadiusCard({
  schoolId,
  schoolName,
  onMsg,
}: {
  schoolId: string;
  schoolName: string;
  onMsg: (msg: string) => void;
}) {
  const [settings, setSettings] = useState<StaffAttendanceSettings | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [missing, setMissing] = useState(false);
  const [radius, setRadius] = useState("200");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      const { settings: s, missing: m } = await fetchStaffSettings(schoolId);
      if (!live) return;
      setSettings(s);
      setMissing(m);
      if (s) setRadius(String(s.radius_m));
      setLoaded(true);
    })();
    return () => {
      live = false;
    };
  }, [schoolId]);

  const save = async () => {
    const radiusM = Number(radius);
    if (!Number.isFinite(radiusM) || radiusM < 20 || radiusM > 5000) {
      onMsg("Radius must be between 20 and 5000 metres.");
      return;
    }
    setSaving(true);
    try {
      // Update the existing row, or create one with defaults plus
      // this radius - never overwrite the admin's other settings.
      const { data, error } = settings
        ? await supabase
            .from("staff_attendance_settings")
            .update({ radius_m: Math.round(radiusM), updated_at: new Date().toISOString() })
            .eq("school_id", schoolId)
            .select("*")
            .single()
        : await supabase
            .from("staff_attendance_settings")
            .insert({ school_id: schoolId, radius_m: Math.round(radiusM) })
            .select("*")
            .single();
      if (error) {
        onMsg(
          isStaffAttendanceMissing(error)
            ? STAFF_ATTENDANCE_MIGRATION_MSG
            : `Could not save the radius: ${error.message}`,
        );
        return;
      }
      setSettings(data as StaffAttendanceSettings);
      onMsg(
        `${schoolName} staff clock-in radius set to ${Math.round(radiusM)} m. Staff can clock in any time of day inside that area.`,
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <h2 className="mb-3 font-semibold">Staff attendance radius</h2>
      {!loaded ? (
        <p className="text-sm text-slate-500">Loading...</p>
      ) : missing ? (
        <p className="text-sm text-slate-500">{STAFF_ATTENDANCE_MIGRATION_MSG}</p>
      ) : (
        <>
          <p className="mb-3 text-sm text-slate-500">
            {settings
              ? `Current radius ${settings.radius_m} m. School location ${
                  settings.latitude !== null && settings.longitude !== null
                    ? "is set"
                    : "is not set yet - the school admin sets it under Staff Attendance"
                }. Resumption ${settings.resumption_time.slice(0, 5)} (grace ${settings.grace_minutes} min).`
              : "Staff attendance is not set up for this school yet. Setting a radius here creates the settings with defaults - the school admin still sets the school location."}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {[100, 200, 300, 500, 1000].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRadius(String(r))}
                className={`rounded-full px-4 py-2 text-sm font-semibold ${
                  Number(radius) === r
                    ? "bg-royal text-white"
                    : "border border-line bg-white text-slate-600"
                }`}
              >
                {r} m
              </button>
            ))}
            <label className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">Custom</span>
              <input
                type="number"
                min={20}
                max={5000}
                className={`${inputCls} w-28`}
                value={radius}
                onChange={(e) => setRadius(e.target.value)}
                aria-label="Custom radius in metres"
              />
              <span className="text-slate-500">metres</span>
            </label>
          </div>
          <button type="button" className={`${btnCls} mt-3`} disabled={saving} onClick={() => void save()}>
            {saving ? "Saving..." : "Save radius"}
          </button>
          <p className="mt-2 text-xs text-slate-400">
            For bigger compounds that need more than 200 m. The school admin sees the
            same value under Staff Attendance and can also change it - last save wins.
            Only you see this card, on the Mother Board.
          </p>
        </>
      )}
    </Card>
  );
}
