"use client";

import { useEffect, useState } from "react";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { useAuth, useCanManage } from "@/lib/auth";
import type { ClassRow, Parent, ParentChild, School, Student } from "@/lib/types";
import {
  btnCls,
  Card,
  ConfigBanner,
  inputCls,
  labelCls,
  PageHeader,
  SearchSelect,
} from "@/components/ui";
import { friendlyError } from "@/lib/friendly-error";

// Same email pattern the registration form uses (register-form.tsx).
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Phone is optional, but when filled it must look like a real
 *  number: digits with an optional leading +, 7-15 digits once
 *  spaces and dashes are stripped (Nigerian and international). */
function phoneProblem(value: string): string {
  const v = value.trim();
  if (!v) return "";
  return /^\+?\d{7,15}$/.test(v.replace(/[\s-]/g, ""))
    ? ""
    : "Enter a valid phone number, e.g. 0803 123 4567 or +234 803 123 4567.";
}

function emailProblem(value: string): string {
  const v = value.trim();
  if (!v) return "";
  return EMAIL_RE.test(v) ? "" : "Enter a valid email address, e.g. name@example.com.";
}

export default function Parents() {
  const { schoolId, profile, loading: authLoading } = useAuth();
  const canManage = useCanManage();
  const readOnly = !!profile && !canManage;
  const [school, setSchool] = useState<School | null>(null);
  const [parents, setParents] = useState<Parent[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [links, setLinks] = useState<ParentChild[]>([]);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [phoneError, setPhoneError] = useState("");
  const [emailError, setEmailError] = useState("");
  const [linkParent, setLinkParent] = useState("");
  const [linkStudent, setLinkStudent] = useState("");
  const [relationship, setRelationship] = useState("Mother");
  const [msg, setMsg] = useState("");
  const [search, setSearch] = useState("");
  const [childClassFilter, setChildClassFilter] = useState("");
  const [classes, setClasses] = useState<ClassRow[]>([]);
  const [loaded, setLoaded] = useState(false);

  const load = async () => {
    const { data: s } = schoolId
      ? await supabase.from("schools").select("*").eq("id", schoolId).single()
      : await supabase.from("schools").select("*").order("created_at").limit(1).single();
    if (!s) return;
    setSchool(s);
    const [{ data: p }, { data: st }, { data: c }] = await Promise.all([
      supabase.from("parents").select("*").eq("school_id", s.id).order("last_name"),
      supabase.from("students").select("*").eq("school_id", s.id).order("last_name"),
      supabase.from("classes").select("*").eq("school_id", s.id).order("name"),
    ]);
    setParents(p ?? []);
    setStudents(st ?? []);
    setClasses(c ?? []);
    const parentIds = (p ?? []).map((x) => x.id);
    const { data: l } = parentIds.length
      ? await supabase.from("parent_children").select("*").in("parent_id", parentIds)
      : { data: [] as ParentChild[] };
    setLinks(l ?? []);
    setLoaded(true);
  };

  useEffect(() => {
    if (isSupabaseConfigured && !authLoading) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, schoolId]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!school || !firstName.trim() || !lastName.trim()) return;
    // Phone and email are optional, but a filled-in one must be valid.
    const pErr = phoneProblem(phone);
    const eErr = emailProblem(email);
    setPhoneError(pErr);
    setEmailError(eErr);
    if (pErr || eErr) return;
    const { error } = await supabase.from("parents").insert({
      school_id: school.id,
      first_name: firstName.trim(),
      last_name: lastName.trim(),
      phone: phone.trim() || null,
      email: email.trim() || null,
    });
    if (error) {
      // Keep what was typed so it can be corrected, not re-typed.
      setMsg(friendlyError(error, {
        duplicate: "A parent with those details already exists.",
        fallback: "Could not add the parent. Please try again.",
      }));
      return;
    }
    setMsg("Parent added.");
    setFirstName(""); setLastName(""); setPhone(""); setEmail("");
    setPhoneError(""); setEmailError("");
    load();
  };

  const link = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkParent || !linkStudent) {
      setMsg("Pick a parent and a child to link.");
      return;
    }
    const { error } = await supabase.from("parent_children").insert({
      parent_id: linkParent,
      student_id: linkStudent,
      relationship,
    });
    if (error) {
      setMsg(friendlyError(error, {
        duplicate: "This parent is already linked to this child.",
        fallback: "Could not link the parent to the child. Please try again.",
      }));
      return;
    }
    setMsg("Parent linked to child.");
    setLinkParent("");
    setLinkStudent("");
    load();
  };

  const childrenOf = (parentId: string) =>
    links
      .filter((l) => l.parent_id === parentId)
      .map((l) => {
        const s = students.find((x) => x.id === l.student_id);
        return s ? `${s.first_name} ${s.last_name} (${l.relationship ?? "Parent"})` : null;
      })
      .filter(Boolean);

  const filteredParents = parents.filter((p) => {
    const q = search.trim().toLowerCase();
    if (q) {
      const hay = `${p.first_name} ${p.last_name} ${p.phone ?? ""} ${p.email ?? ""} ${childrenOf(p.id).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (childClassFilter) {
      const childIds = links.filter((l) => l.parent_id === p.id).map((l) => l.student_id);
      const hasChildInClass = students.some(
        (s) => childIds.includes(s.id) && s.class_id === childClassFilter,
      );
      if (!hasChildInClass) return false;
    }
    return true;
  });

  return (
    <div>
      <ConfigBanner />
      <PageHeader title="Parents" sub="Parents, linked to their children - siblings share one parent record." />
      {readOnly && (
        <div className="mb-4 rounded-xl border border-skybrand/40 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Signed in as {profile?.role.replace("_", " ")} - read-only view.
        </div>
      )}
      {msg && <p className="mb-4 text-sm font-medium text-royal">{msg}</p>}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-4">
          <Card>
            <h2 className="mb-3 font-semibold">Add a parent</h2>
            <form onSubmit={add} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div><label className={labelCls}>First name</label><input className={inputCls} value={firstName} onChange={(e) => setFirstName(e.target.value)} /></div>
                <div><label className={labelCls}>Last name</label><input className={inputCls} value={lastName} onChange={(e) => setLastName(e.target.value)} /></div>
              </div>
              <div>
                <label className={labelCls}>Phone (optional)</label>
                <input
                  className={inputCls}
                  type="tel"
                  autoComplete="tel"
                  value={phone}
                  onChange={(e) => { setPhone(e.target.value); if (phoneError) setPhoneError(phoneProblem(e.target.value)); }}
                  onBlur={() => setPhoneError(phoneProblem(phone))}
                  aria-invalid={!!phoneError}
                />
                {phoneError && <p className="mt-1 text-xs font-medium text-red-600">{phoneError}</p>}
              </div>
              <div>
                <label className={labelCls}>Email (optional)</label>
                <input
                  className={inputCls}
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => { setEmail(e.target.value); if (emailError) setEmailError(emailProblem(e.target.value)); }}
                  onBlur={() => setEmailError(emailProblem(email))}
                  aria-invalid={!!emailError}
                />
                {emailError && <p className="mt-1 text-xs font-medium text-red-600">{emailError}</p>}
              </div>
              <button className={btnCls} disabled={!isSupabaseConfigured || readOnly}>Add parent</button>
            </form>
          </Card>
          <Card>
            <h2 className="mb-3 font-semibold">Link parent to child</h2>
            <form onSubmit={link} className="space-y-3">
              <SearchSelect
                label="Parent"
                value={linkParent}
                onChange={setLinkParent}
                placeholder="- Pick a parent -"
                required
                options={parents.map((p) => ({
                  value: p.id,
                  label: `${p.first_name} ${p.last_name}${p.phone ? ` (${p.phone})` : ""}`,
                }))}
              />
              <SearchSelect
                label="Child"
                value={linkStudent}
                onChange={setLinkStudent}
                placeholder="- Pick a pupil -"
                required
                options={students.map((s) => ({
                  value: s.id,
                  label: `${s.first_name} ${s.last_name} (${s.admission_no})`,
                }))}
              />
              <div><label className={labelCls}>Relationship</label>
                <select className={inputCls} value={relationship} onChange={(e) => setRelationship(e.target.value)}>
                  <option>Mother</option><option>Father</option><option>Guardian</option>
                </select></div>
              <button className={btnCls} disabled={!isSupabaseConfigured || readOnly}>Link</button>
            </form>
          </Card>
        </div>
        <Card>
          <h2 className="mb-3 font-semibold">Parents ({loaded ? `${filteredParents.length} of ${parents.length}` : "…"})</h2>
          <div className="mb-3 grid gap-2 md:grid-cols-2">
            <input className={inputCls} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, phone, email or child…" />
            <select className={inputCls} value={childClassFilter} onChange={(e) => setChildClassFilter(e.target.value)}>
              <option value="">All classes (child)</option>
              {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <ul className="space-y-2 text-sm">
            {filteredParents.map((p) => (
              <li key={p.id} className="rounded-lg bg-mist px-3 py-2">
                <strong>{p.first_name} {p.last_name}</strong> · {p.phone ?? "no phone"}
                <span className="block text-xs text-slate-500">
                  Children: {childrenOf(p.id).join(", ") || "none linked yet"}
                </span>
              </li>
            ))}
            {!loaded && <li className="text-slate-400">Loading parents…</li>}
            {loaded && filteredParents.length === 0 && <li className="text-slate-400">No parents match these filters.</li>}
          </ul>
        </Card>
      </div>
    </div>
  );
}
