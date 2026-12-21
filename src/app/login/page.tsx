"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { PENDING_INVITE_KEY, useAuth } from "@/lib/auth";
import { completeInvite, completePendingInviteForEmail } from "@/lib/invites";
import {
  PENDING_REGISTRATION_KEY,
  registerSelf,
  type RegistrationInput,
} from "@/lib/registration";
import { fetchSchoolBranding, type SchoolBranding } from "@/lib/logo";
import { fetchSchoolBySlug } from "@/lib/slug";
import { SchoolLogo } from "@/components/school-logo";
import PasswordInput from "@/components/password-input";
import { btnCls, Card, ConfigBanner, inputCls, labelCls, PageHeader } from "@/components/ui";

/** Sign in. On a school path (/<slug>/login) the school's logo shows
 *  and sign-in lands in that school's workspace. */
export default function Login({ schoolSlug }: { schoolSlug?: string }) {
  const router = useRouter();
  const { user, profile, loading } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [resetSent, setResetSent] = useState(false);
  // Branding of the school that invited this person (if they arrived
  // via an invite): the school's logo shows on the sign-in page.
  const [branding, setBranding] = useState<SchoolBranding | null>(null);

  useEffect(() => {
    (async () => {
      // A school path brands the sign-in page with that school.
      if (schoolSlug) {
        const bySlug = await fetchSchoolBySlug(schoolSlug);
        if (bySlug) {
          setBranding({ name: bySlug.name, motto: bySlug.motto, logo_url: bySlug.logo_url });
          return;
        }
      }
      try {
        const token = localStorage.getItem(PENDING_INVITE_KEY);
        if (!token) return;
        const { data: inv } = await supabase
          .from("invites")
          .select("school_id")
          .eq("token", token)
          .eq("status", "Pending")
          .maybeSingle();
        const schoolId = (inv as { school_id: string } | null)?.school_id;
        if (schoolId) setBranding(await fetchSchoolBranding(schoolId));
      } catch {
        /* ignore - platform branding is the fallback */
      }
    })();
  }, [schoolSlug]);

  // Already signed in: finish any pending invite or registration,
  // then send them onward.
  // Each role lands in its own workspace: the platform owner on the
  // Mother Board, the school admin on the school overview, and
  // teachers / students / parents in their own workspaces
  // (/<slug>/teacher, /<slug>/student, /<slug>/parent).
  useEffect(() => {
    if (loading || !user) return;
    (async () => {
      try {
        const token = localStorage.getItem(PENDING_INVITE_KEY);
        if (token) {
          const res = await completeInvite(token);
          if (!res.ok) setMsg(res.error ?? "Could not finish your invite.");
        }
      } catch {
        /* ignore */
      }
      // A login created at school creation never opened the invite
      // link, so no token was saved: find the pending invite by the
      // signed-in email instead, scoped to this school's path only,
      // so an invite for another school is never finished here.
      try {
        const email = (user.email ?? "").toLowerCase();
        if (email && schoolSlug) {
          const bySlug = await fetchSchoolBySlug(schoolSlug);
          const schoolId = bySlug?.id ?? null;
          if (schoolId) {
            const res = await completePendingInviteForEmail(email, schoolId);
            if (!res.ok) setMsg(res.error ?? "Could not finish your invite.");
          }
        }
      } catch {
        /* ignore */
      }
      // A self-registration created while email confirmation was on:
      // finish it now that the user is signed in.
      try {
        const raw = localStorage.getItem(PENDING_REGISTRATION_KEY);
        if (raw) {
          const input = JSON.parse(raw) as RegistrationInput;
          const res = await registerSelf(input);
          if (res.ok) {
            localStorage.removeItem(PENDING_REGISTRATION_KEY);
          } else {
            setMsg(res.error ?? "Could not finish your registration.");
          }
        }
      } catch {
        /* ignore - the user can re-register from the school link */
      }
      // Read the profile fresh - a brand-new invite user has no profile
      // in context yet (completeInvite just created it).
      const { data: prof } = await supabase
        .from("profiles")
        .select("role, school_id")
        .eq("id", user.id)
        .maybeSingle();
      const role = (prof as { role: string } | null)?.role ?? profile?.role;
      const schoolId =
        (prof as { school_id: string | null } | null)?.school_id ??
        profile?.school_id ??
        null;
      let slug = schoolSlug ?? null;
      if (!slug && schoolId) {
        const { data } = await supabase
          .from("schools")
          .select("slug")
          .eq("id", schoolId)
          .maybeSingle();
        slug = (data as { slug: string } | null)?.slug ?? null;
      }
      const base = slug ? `/${slug}` : "";
      let dest = `${base}/` || "/";
      if (role === "platform_owner") dest = "/mother-board";
      else if (role === "manager") dest = "/manager";
      else if (role === "teacher") dest = `${base}/teacher`;
      else if (role === "student") dest = `${base}/student`;
      else if (role === "parent") dest = `${base}/parent`;
      router.replace(dest);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, user]);

  const signIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;
    setBusy(true);
    setMsg("");
    const { error } = await supabase.auth.signInWithPassword({
      email: email.trim().toLowerCase(),
      password,
    });
    if (error) {
      setMsg(`Could not sign in: ${error.message}`);
      setBusy(false);
      return;
    }
    // Finish a pending invite (accept flow that waited on email confirmation).
    try {
      const token = localStorage.getItem(PENDING_INVITE_KEY);
      if (token) {
        const res = await completeInvite(token);
        if (!res.ok) setMsg(res.error ?? "Could not finish your invite.");
      }
    } catch {
      /* ignore */
    }
    // Same for a login created at school creation: no token was saved,
    // so find the pending invite by this email instead - scoped to
    // this school's path only.
    try {
      if (schoolSlug) {
        const bySlug = await fetchSchoolBySlug(schoolSlug);
        const schoolId = bySlug?.id ?? null;
        if (schoolId) {
          const res = await completePendingInviteForEmail(
            email.trim().toLowerCase(),
            schoolId,
          );
          if (!res.ok) setMsg(res.error ?? "Could not finish your invite.");
        }
      }
    } catch {
      /* ignore */
    }
    setBusy(false);
    router.refresh();
  };

  const forgotPassword = async () => {
    if (!email.trim()) {
      setMsg("Enter your email above first, then tap “Forgot password?”.");
      return;
    }
    setBusy(true);
    const { error } = await supabase.auth.resetPasswordForEmail(
      email.trim().toLowerCase(),
      { redirectTo: `${window.location.origin}/reset-password` },
    );
    setMsg(
      error
        ? `Could not send reset email: ${error.message}`
        : "Reset email sent - check your inbox.",
    );
    if (!error) setResetSent(true);
    setBusy(false);
  };

  return (
    <div>
      <ConfigBanner />
      <PageHeader title="Sign in" sub="Digital SchoolVerse - school staff, teachers, parents and students sign in here. The platform owner signs in here too." />
      {branding && (
        <div className="mb-4 flex items-center gap-3">
          <SchoolLogo name={branding.name} logoUrl={branding.logo_url} size={56} />
          <div>
            <p className="font-bold text-ink">{branding.name}</p>
            {branding.motto && <p className="text-sm italic text-slate-500">{branding.motto}</p>}
          </div>
        </div>
      )}
      {msg && <p className="mb-4 text-sm font-medium text-royal">{msg}</p>}
      <div className="max-w-md">
        <Card>
          <form onSubmit={signIn} className="space-y-3">
            <div>
              <label className={labelCls}>Email</label>
              <input
                className={inputCls}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@school.com"
                autoComplete="email"
              />
            </div>
            <div>
              <label className={labelCls}>Password</label>
              <PasswordInput
                value={password}
                onChange={setPassword}
                placeholder="Your password"
                autoComplete="current-password"
              />
            </div>
            <button className={btnCls} disabled={busy || !isSupabaseConfigured}>
              {busy ? (
                <>
                  <span className="dsv-spinner" aria-hidden="true" />
                  Signing in…
                </>
              ) : (
                "Sign in"
              )}
            </button>
          </form>
          <button
            type="button"
            className="mt-3 text-sm font-semibold text-royal"
            onClick={forgotPassword}
            disabled={busy}
          >
            Forgot password?
          </button>
          {resetSent && (
            <p className="mt-2 text-xs text-slate-500">
              The reset link goes to /reset-password on this site.
            </p>
          )}
          <p className="mt-3 text-sm text-slate-500">
            Platform owner?{" "}
            <Link href="/owner/login" className="font-semibold text-royal">
              Sign in by email →
            </Link>
          </p>
        </Card>
        <p className="mt-4 text-sm text-slate-500">
          No account yet?{" "}
          {schoolSlug ? (
            <>
              Register at your school - no invite needed:{" "}
              <Link href={`/${schoolSlug}/register`} className="font-semibold text-royal">
                /{schoolSlug}/register →
              </Link>{" "}
              School admins are still invited by the platform owner from the
              Mother Board.
            </>
          ) : (
            <>
              Teachers, students and parents register from their
              school&apos;s own link (ask your school admin for it - it looks
              like digital-schoolverse.vercel.app/your-school/register). School
              admins are invited by the platform owner from the Mother Board.
            </>
          )}
        </p>
      </div>
    </div>
  );
}
