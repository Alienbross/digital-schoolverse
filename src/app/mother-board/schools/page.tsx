"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { createAuthUserForInvite, createInvite, inviteLink, sendInviteEmail } from "@/lib/invites";
import { schoolPath, slugify, slugProblem } from "@/lib/slug";
import type { School, SchoolInvite } from "@/lib/types";
import { schoolCounts } from "@/lib/mother-board";
import { SchoolLogo } from "@/components/school-logo";
import { AiAvatarImage, AiAvatarPicker } from "@/components/ai-avatar";
import { DEFAULT_AI_AVATAR } from "@/lib/ai-avatar";
import { PrimaryColorField } from "@/components/primary-color-picker";
import {
  DEFAULT_PRIMARY_COLOR,
  normalizeHexColor,
} from "@/lib/branding";
import PasswordInput from "@/components/password-input";
import { btnCls, Card, inputCls, labelCls } from "@/components/ui";

type Counts = { students: number; teachers: number; parents: number; openComplaints: number };

export default function MotherBoardSchools() {
  const { user } = useAuth();
  const [schools, setSchools] = useState<School[]>([]);
  const [counts, setCounts] = useState<Record<string, Counts>>({});
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [plan, setPlan] = useState("Basic");
  const [adminEmail, setAdminEmail] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [aiAvatar, setAiAvatar] = useState(DEFAULT_AI_AVATAR);
  const [customColor, setCustomColor] = useState(false);
  const [primaryHex, setPrimaryHex] = useState(DEFAULT_PRIMARY_COLOR);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [inviteUrl, setInviteUrl] = useState("");
  // Pending school-admin invite per school, so the link stays visible
  // on the school row - it is not lost when this page reloads.
  const [adminInvites, setAdminInvites] = useState<Record<string, SchoolInvite>>({});
  // Inline slug editing per school: slug text being edited, by school id.
  const [editSlug, setEditSlug] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState("");

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(""), 2000);
    } catch {
      /* clipboard unavailable - the link text is visible to copy by hand */
    }
  };

  const schoolUrl = (s: School) =>
    s.slug ? `${window.location.origin}${schoolPath(s.slug)}` : "";

  const load = async () => {
    const { data } = await supabase.from("schools").select("*").order("created_at");
    const list = (data as School[]) ?? [];
    setSchools(list);
    const next: Record<string, Counts> = {};
    for (const s of list) next[s.id] = await schoolCounts(s.id);
    setCounts(next);
    const { data: inv } = await supabase
      .from("invites")
      .select("*")
      .eq("role", "school_admin")
      .eq("status", "Pending")
      .order("created_at", { ascending: false });
    const bySchool: Record<string, SchoolInvite> = {};
    for (const row of (inv as SchoolInvite[]) ?? []) {
      if (!bySchool[row.school_id]) bySchool[row.school_id] = row;
    }
    setAdminInvites(bySchool);
    setLoading(false);
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const createSchool = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const cleanSlug = slugify(slug.trim() || name);
    const problem = slugProblem(cleanSlug);
    if (problem) {
      setMsg(`Could not create school: ${problem}`);
      return;
    }
    setBusy(true);
    setMsg("");
    setInviteUrl("");
    const adminPw = adminPassword.trim();
    if (adminEmail.trim() && adminPw && adminPw.length < 8) {
      setMsg("The admin password needs at least 8 characters - or leave it blank and the admin sets their own password from the invite link.");
      setBusy(false);
      return;
    }
    const pickedColor = customColor ? normalizeHexColor(primaryHex) : null;
    if (customColor && !pickedColor) {
      setMsg("Pick a valid primary colour, e.g. #1D4ED8 - or leave the custom colour off.");
      setBusy(false);
      return;
    }
    const { data, error } = await supabase
      .from("schools")
      .insert({
        name: name.trim(),
        slug: cleanSlug,
        email: email.trim() || null,
        phone: phone.trim() || null,
        plan,
        status: "Trial",
        ai_avatar: aiAvatar,
        primary_color: pickedColor,
        primary_color_source: pickedColor ? "manual" : null,
      })
      .select("*")
      .single();
    if (error || !data) {
      const taken =
        (error as { code?: string } | null)?.code === "23505" ||
        (error?.message ?? "").toLowerCase().includes("duplicate");
      setMsg(
        taken
          ? `Could not create school: the short name "${cleanSlug}" is already taken - try another.`
          : `Could not create school: ${error?.message ?? "unknown error"}`,
      );
      setBusy(false);
      return;
    }
    const school = data as School;
    let note = `School ${school.name} created (Trial, ${plan}) - its address is ${schoolPath(school.slug)}.`;
    if (adminEmail.trim()) {
      // The admin's login, created here so they can sign in straight
      // away: a throwaway client creates their auth account with the
      // password set above, without touching the owner's session.
      // If no password was set, or the login could not be created
      // (e.g. that email already has a login), the invite link below
      // is the fallback - the admin sets a password from the link.
      let authReady = false;
      if (adminPw) {
        const created = await createAuthUserForInvite({
          email: adminEmail.trim(),
          password: adminPw,
        });
        if (created.ok) {
          authReady = true;
        } else {
          note += ` The admin login could not be created (${created.error}) - the admin sets a password from the invite link instead.`;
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
      if (res.invite) {
        const link = inviteLink(res.invite.token, school.slug);
        setInviteUrl(link);
        // Live email on top of the link: with no key configured this
        // sends nothing and the link below is shared by hand.
        const emailed = await sendInviteEmail({
          email: adminEmail.trim(),
          schoolName: school.name,
          role: "school_admin",
          link,
        });
        if (emailed.sent) {
          note += authReady
            ? " Admin invite created - invite email sent. The admin signs in with the password you set."
            : " Admin invite created - invite email sent, and the link is shown below.";
        } else {
          note += authReady
            ? " No invite email was sent (live email is not connected yet) - share the link below AND the password you set with the admin yourself. The admin signs in with them."
            : " No invite email was sent (live email is not connected yet) - share the link below with the admin yourself. The admin opens it and sets a password.";
        }
      } else {
        note += ` But the admin invite failed: ${res.error}`;
      }
    }
    setMsg(note);
    setName(""); setSlug(""); setSlugTouched(false); setEmail(""); setPhone(""); setAdminEmail(""); setAdminPassword(""); setAiAvatar(DEFAULT_AI_AVATAR); setCustomColor(false); setPrimaryHex(DEFAULT_PRIMARY_COLOR);
    setBusy(false);
    load();
  };

  const saveSlug = async (s: School) => {
    const cleanSlug = slugify((editSlug[s.id] ?? s.slug ?? "").trim());
    const problem = slugProblem(cleanSlug);
    if (problem) {
      setMsg(`Could not save short name: ${problem}`);
      return;
    }
    const { error } = await supabase
      .from("schools")
      .update({ slug: cleanSlug })
      .eq("id", s.id);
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
    setMsg(`${s.name} now lives at ${schoolPath(cleanSlug)}.`);
    setEditSlug((prev) => {
      const next = { ...prev };
      delete next[s.id];
      return next;
    });
    load();
  };

  const setStatus = async (s: School, status: string) => {
    const { error } = await supabase.from("schools").update({ status }).eq("id", s.id);
    setMsg(error ? `Could not update: ${error.message}` : `${s.name} is now ${status}.`);
    load();
  };

  const changePlan = async (s: School, planValue: string) => {
    const { error } = await supabase.from("schools").update({ plan: planValue }).eq("id", s.id);
    setMsg(error ? `Could not update: ${error.message}` : `${s.name} is now on ${planValue}.`);
    load();
  };

  const deleteSchool = async (s: School) => {
    if (!window.confirm(`Delete ${s.name} and ALL of its data (students, teachers, fees, everything)? This cannot be undone.`)) return;
    const { error } = await supabase.from("schools").delete().eq("id", s.id);
    setMsg(error ? `Could not delete: ${error.message}` : `${s.name} deleted.`);
    load();
  };

  return (
    <div>
      {msg && <p className="mb-4 text-sm font-medium text-royal">{msg}</p>}
      {inviteUrl && (
        <Card>
          <h2 className="mb-2 font-semibold">Admin invite link - share it with the school admin</h2>
          <p className="mb-2 break-all rounded-lg bg-mist px-3 py-2 font-mono text-xs">{inviteUrl}</p>
          <p className="text-sm font-semibold text-ink">
            No email was sent - live email is not connected yet. Copy this
            link and send it to the admin yourself (WhatsApp, email, SMS).
          </p>
          <p className="mt-1 text-xs text-slate-500">
            If you set a password above, send that too - the admin signs in
            with this link and that password. If you did not set one, the
            admin opens the link and chooses a password there. The link
            stays on the school row below and on the Invites page.
          </p>
          <button
            className="mt-2 text-sm font-semibold text-royal"
            onClick={() => copyText(inviteUrl, "new-invite")}
          >
            {copied === "new-invite" ? "Copied ✓" : "Copy link"}
          </button>
        </Card>
      )}

      <div className="mt-4 grid gap-4 md:grid-cols-3">
        <Card>
          <h2 className="mb-3 font-semibold">Create a school</h2>
          <form onSubmit={createSchool} className="space-y-3">
            <div><label className={labelCls}>School name</label><input className={inputCls} value={name} onChange={(e) => { setName(e.target.value); if (!slugTouched) setSlug(slugify(e.target.value)); }} placeholder="e.g. Greenfield Academy" /></div>
            <div><label className={labelCls}>Short name (its web address)</label>
              <div className="flex items-center gap-1">
                <span className="shrink-0 text-xs text-slate-400">…/ </span>
                <input className={inputCls} value={slug} onChange={(e) => { setSlugTouched(true); setSlug(e.target.value.toLowerCase()); }} placeholder="greenfield" />
              </div>
              <p className="mt-1 text-xs text-slate-400">
                Lowercase letters, numbers and hyphens only. This is the
                school&apos;s address: {slug ? schoolPath(slugify(slug) || "greenfield") : "/greenfield"} - suggested from the name, change it if you like.
              </p>
            </div>
            <div><label className={labelCls}>School email</label><input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
            <div><label className={labelCls}>School phone</label><input className={inputCls} value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
            <div><label className={labelCls}>Plan</label>
              <select className={inputCls} value={plan} onChange={(e) => setPlan(e.target.value)}>
                <option>Basic</option><option>Premium</option><option>Diamond</option>
              </select></div>
            <div><label className={labelCls}>School admin email (optional - creates their invite now)</label><input className={inputCls} type="email" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} placeholder="admin@school.com" /></div>
            <div>
              <label className={labelCls}>School admin password (optional - their first password)</label>
              <PasswordInput value={adminPassword} onChange={setAdminPassword} autoComplete="new-password" placeholder="At least 8 characters" />
              <p className="mt-1 text-xs text-slate-400">
                Set this and the admin signs in straight away with this email
                and password - send them both yourself, no email is sent.
                Leave it blank and the admin chooses a password from the
                invite link instead.
              </p>
            </div>
            <div>
              <label className={labelCls}>Primary colour</label>
              <label className="mb-2 flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={customColor}
                  onChange={(e) => setCustomColor(e.target.checked)}
                />
                Set a custom primary colour
              </label>
              {customColor && <PrimaryColorField hex={primaryHex} onHexChange={setPrimaryHex} />}
              <p className="mt-1 text-xs text-slate-400">
                Leave this off and the portal uses Royal Blue, or the colour
                read from the school logo once it is uploaded. Set it to
                match the school logo yourself - only you can set it here,
                the school admin cannot.
              </p>
            </div>
            <div>
              <label className={labelCls}>AI avatar - the icon users see on the AI assistant</label>
              <AiAvatarPicker value={aiAvatar} onChange={setAiAvatar} />
              <p className="mt-1 text-xs text-slate-400">
                Each school gets its own avatar, so every client feels
                unique. Only you can pick or change it, here on the
                Mother Board - the school admin cannot.
              </p>
            </div>
            <button className={btnCls} disabled={busy}>Create school</button>
          </form>
          <p className="mt-3 text-xs text-slate-400">
            New schools start on Trial. With a password set above, the admin
            signs in at the school&apos;s login page with the email and
            password you set. Without one, the admin opens the invite link
            and sets a password there.
          </p>
        </Card>

        <div className="md:col-span-2">
          <Card>
            <h2 className="mb-3 font-semibold">All schools ({loading ? "…" : schools.length})</h2>
            <ul className="space-y-3 text-sm">
              {schools.map((s) => {
                const c = counts[s.id];
                return (
                  <li key={s.id} className="rounded-lg bg-mist px-3 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2">
                        <SchoolLogo name={s.name} logoUrl={s.logo_url} size={32} />
                        <AiAvatarImage value={s.ai_avatar} size={32} />
                        <span>
                          <strong>{s.name}</strong>{" "}
                          <span className="text-xs text-slate-500">{s.plan} · {s.status}</span>
                        </span>
                      </span>
                      <Link href={`/mother-board/schools/${s.id}`} className="shrink-0 font-semibold text-royal">
                        Control →
                      </Link>
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      {c ? `${c.students} pupils · ${c.teachers} teachers · ${c.parents} parents · ${c.openComplaints} open complaints` : "…"}
                      {s.email ? ` · ${s.email}` : ""}
                    </p>
                    <p className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                      {s.slug ? (
                        <>
                          <Link href={schoolPath(s.slug)} className="break-all font-mono font-semibold text-royal">
                            {schoolUrl(s).replace(/^https?:\/\//, "")}
                          </Link>
                          <button
                            className="font-semibold text-royal"
                            onClick={() => copyText(schoolUrl(s), `url-${s.id}`)}
                          >
                            {copied === `url-${s.id}` ? "Copied ✓" : "Copy link"}
                          </button>
                          <Link href={schoolPath(s.slug)} className="font-semibold text-royal">
                            Open portal →
                          </Link>
                        </>
                      ) : (
                        <span className="text-slate-400">No web address yet - set a short name below.</span>
                      )}
                    </p>
                    {adminInvites[s.id] && (
                      <p className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                        <span className="text-slate-500">
                          Admin invite - Pending
                          {adminInvites[s.id].auth_created ? " · login ready (password set at creation)" : " · admin sets a password from the link"}
                          :
                        </span>
                        <span className="break-all font-mono text-royal">
                          {inviteLink(adminInvites[s.id].token, s.slug)}
                        </span>
                        <button
                          className="font-semibold text-royal"
                          onClick={() => copyText(inviteLink(adminInvites[s.id].token, s.slug), `inv-${s.id}`)}
                        >
                          {copied === `inv-${s.id}` ? "Copied ✓" : "Copy invite link"}
                        </button>
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                      <label className="text-slate-500">Short name</label>
                      <input
                        className="w-40 rounded border border-line bg-white px-2 py-1"
                        value={editSlug[s.id] ?? s.slug ?? ""}
                        onChange={(e) => setEditSlug((prev) => ({ ...prev, [s.id]: e.target.value.toLowerCase() }))}
                        placeholder="greenfield"
                      />
                      <button className="font-semibold text-royal" onClick={() => saveSlug(s)}>
                        Save short name
                      </button>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                      <label className="text-slate-500">Plan</label>
                      <select
                        className="rounded border border-line bg-white px-2 py-1"
                        value={s.plan}
                        onChange={(e) => changePlan(s, e.target.value)}
                      >
                        <option>Basic</option><option>Premium</option><option>Diamond</option>
                      </select>
                      {s.status === "Suspended" ? (
                        <button className="font-semibold text-green-700" onClick={() => setStatus(s, "Active")}>
                          Unsuspend
                        </button>
                      ) : (
                        <button className="font-semibold text-amber-700" onClick={() => setStatus(s, "Suspended")}>
                          Suspend
                        </button>
                      )}
                      <button className="font-semibold text-red-600" onClick={() => deleteSchool(s)}>
                        Delete school
                      </button>
                    </div>
                  </li>
                );
              })}
              {loading && <li className="text-slate-400">Loading schools…</li>}
              {!loading && schools.length === 0 && <li className="text-slate-400">No schools yet.</li>}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
