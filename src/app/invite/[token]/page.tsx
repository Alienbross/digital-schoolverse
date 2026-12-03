"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { PENDING_INVITE_KEY, useAuth } from "@/lib/auth";
import { completeInvite, fetchInvite } from "@/lib/invites";
import { fetchSchoolBranding, type SchoolBranding } from "@/lib/logo";
import { SchoolLogo } from "@/components/school-logo";
import PasswordInput from "@/components/password-input";
import type { SchoolInvite } from "@/lib/types";
import { btnCls, Card, inputCls, labelCls, PageHeader } from "@/components/ui";

/** Accept an invite: /invite/<token>
 *  1. Shows who the invite is for (email, role, school) and whether it
 *     is still valid.
 *  2. The invitee sets a password -> Supabase Auth account is created.
 *  3. Their profile (role + school from the invite) is created and the
 *     invite is marked Accepted.
 *  If Supabase asks for email confirmation, the account is created but
 *  there is no session yet: the token is saved and the profile is
 *  finished on first sign-in (see /login). To skip that step, turn off
 *  "Confirm email" in Supabase -> Authentication -> Providers -> Email.
 *
 *  On a school path (/<slug>/invite/<token>) the person lands back in
 *  that school's portal after accepting.
 */
export default function AcceptInvite({ schoolSlug }: { schoolSlug?: string }) {
  const params = useParams<{ token: string }>();
  const token = params.token;
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();
  const [invite, setInvite] = useState<SchoolInvite | null>(null);
  const [branding, setBranding] = useState<SchoolBranding | null>(null);
  const [fetchState, setFetchState] = useState("loading");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [done, setDone] = useState(false);
  // The login was already created (e.g. the owner set the password at
  // school creation): sign-up would fail as "already registered", so
  // show the sign-in view instead of a dead end.
  const [loginReady, setLoginReady] = useState(false);
  // An invite already accepted (e.g. an earlier sign-in finished the
  // invite but left no profile): what the signed-in user still needs.
  const [recovery, setRecovery] = useState<
    "checking" | "no-profile" | "has-profile" | "signed-out"
  >("checking");

  useEffect(() => {
    if (!token) return;
    (async () => {
      const { invite: inv, error } = await fetchInvite(token);
      if (error || !inv) {
        setFetchState("error");
        setMsg(error ?? "Invite not found.");
        return;
      }
      if (inv.status === "Accepted") {
        // Already accepted: not a dead end. If the account was left
        // half set up (no profile), signing in - or the button below -
        // finishes it through the same RPC the sign-in page uses.
        setInvite(inv);
        setFetchState("accepted");
        setBranding(await fetchSchoolBranding(inv.school_id));
        return;
      }
      if (inv.status !== "Pending") {
        setFetchState("error");
        setMsg(`This invite is ${inv.status.toLowerCase()}. Ask for a new one.`);
        return;
      }
      if (new Date(inv.expires_at).getTime() < Date.now()) {
        setFetchState("error");
        setMsg("This invite has expired. Ask for a new one.");
        return;
      }
      setInvite(inv);
      setFetchState("ready");
      setBranding(await fetchSchoolBranding(inv.school_id));
    })();
  }, [token]);

  // Already signed in with the invited email: finish the invite now.
  useEffect(() => {
    if (authLoading || !user || !invite || done) return;
    if ((user.email ?? "").toLowerCase() !== invite.email.toLowerCase()) return;
    (async () => {
      const res = await completeInvite(token);
      if (res.ok) {
        setDone(true);
        setMsg("Invite accepted - welcome to Digital SchoolVerse.");
      } else {
        setMsg(res.error ?? "Could not finish your invite.");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, user, invite]);

  // Already-accepted invite: work out what the signed-in user needs.
  useEffect(() => {
    if (fetchState !== "accepted" || !invite || done) return;
    if (authLoading) return;
    if (!user || (user.email ?? "").toLowerCase() !== invite.email.toLowerCase()) {
      setRecovery("signed-out");
      return;
    }
    (async () => {
      const { data } = await supabase
        .from("profiles")
        .select("id")
        .eq("id", user.id)
        .maybeSingle();
      setRecovery(data ? "has-profile" : "no-profile");
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchState, invite, authLoading, user, done]);

  const accept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invite) return;
    if (password.length < 8) {
      setMsg("Use at least 8 characters for your password.");
      return;
    }
    if (password !== confirm) {
      setMsg("The two passwords do not match.");
      return;
    }
    setBusy(true);
    setMsg("");
    const { data, error } = await supabase.auth.signUp({
      email: invite.email,
      password,
      options: {
        emailRedirectTo: `${window.location.origin}/invite/${token}`,
      },
    });
    if (error) {
      if (/already registered/i.test(error.message)) {
        setLoginReady(true);
        setMsg(
          "Your login already exists - sign in with the password the platform owner set for you.",
        );
      } else {
        setMsg(`Could not create your account: ${error.message}`);
      }
      setBusy(false);
      return;
    }
    if (!data.session) {
      // Email confirmation is on: account created, no session yet.
      // Save the token; /login finishes the invite on first sign-in.
      try {
        localStorage.setItem(PENDING_INVITE_KEY, token);
      } catch {
        /* ignore */
      }
      setMsg(
        "Account created - check your email and confirm it, then sign in. " +
          "Your invite will finish automatically when you sign in.",
      );
      setBusy(false);
      return;
    }
    const res = await completeInvite(token);
    if (!res.ok) {
      setMsg(res.error ?? "Account created, but the invite could not be finished.");
      setBusy(false);
      return;
    }
    setDone(true);
    setMsg("Invite accepted - welcome to Digital SchoolVerse.");
    setBusy(false);
  };

  // Finish setting up an already-accepted invite that left no profile.
  const finishSetup = async () => {
    setBusy(true);
    setMsg("");
    const res = await completeInvite(token);
    if (!res.ok) {
      setMsg(res.error ?? "Could not finish setting up your account.");
      setBusy(false);
      return;
    }
    setDone(true);
    setMsg("Your account is ready - welcome to Digital SchoolVerse.");
    setBusy(false);
  };

  if (fetchState === "loading") {
    return <p className="text-sm text-slate-500">Checking your invite…</p>;
  }

  if (fetchState === "error" || !invite) {
    return (
      <div>
        <PageHeader title="Invite not valid" sub="This invite link cannot be used." />
        <p className="text-sm text-slate-500">{msg}</p>
      </div>
    );
  }

  if (done) {
    return (
      <div>
        <PageHeader title="You are in" sub="Your login is ready." />
        <p className="mb-4 text-sm text-slate-500">{msg}</p>
        <button
          className={btnCls}
          onClick={() => router.replace(schoolSlug ? `/${schoolSlug}` : "/")}
        >
          Go to your portal →
        </button>
      </div>
    );
  }

  if (fetchState === "accepted" && invite) {
    return (
      <div>
        <PageHeader title="Invite already accepted" sub="This invite was already accepted." />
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
            {recovery === "checking" && (
              <p className="text-sm text-slate-500">Checking your account…</p>
            )}
            {recovery === "no-profile" && (
              <>
                <h2 className="mb-2 font-semibold">Finish setting up my account</h2>
                <p className="text-sm text-slate-500">
                  This invite was accepted, but your account was not finished
                  setting up. Tap below to finish it - no new invite needed.
                </p>
                <button className={`${btnCls} mt-4`} onClick={finishSetup} disabled={busy}>
                  Finish setting up my account
                </button>
              </>
            )}
            {recovery === "has-profile" && (
              <>
                <h2 className="mb-2 font-semibold">Your login is ready</h2>
                <p className="text-sm text-slate-500">
                  This invite was already accepted and your account is set
                  up. Go to your portal.
                </p>
                <button
                  className={`${btnCls} mt-4`}
                  onClick={() => router.replace(schoolSlug ? `/${schoolSlug}` : "/")}
                >
                  Go to your portal →
                </button>
              </>
            )}
            {recovery === "signed-out" && (
              <>
                <h2 className="mb-2 font-semibold">Your login is ready</h2>
                <p className="text-sm text-slate-500">
                  This invite was already accepted. Sign in with {invite.email} -
                  signing in finishes setting up your account if it was left
                  half-done.
                </p>
                <button
                  className={`${btnCls} mt-4`}
                  onClick={() => router.replace(schoolSlug ? `/${schoolSlug}/login` : "/login")}
                >
                  Go to sign in →
                </button>
              </>
            )}
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title={`Join ${invite.school_name}`}
        sub={
          invite.auth_created || loginReady
            ? `You were invited as ${invite.role.replace("_", " ")} - ${invite.email}. Your login is ready - sign in with the password set for you.`
            : `You were invited as ${invite.role.replace("_", " ")} - ${invite.email}. Set a password to create your login.`
        }
      />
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
      {invite.auth_created || loginReady ? (
        <div className="max-w-md">
          <Card>
            <h2 className="mb-2 font-semibold">Your login is ready</h2>
            <p className="text-sm text-slate-500">
              Your login was already created for you. Sign in with this
              email ({invite.email}) and the password the platform owner
              set for you.
            </p>
            <button
              className={`${btnCls} mt-4`}
              onClick={() => router.replace(schoolSlug ? `/${schoolSlug}/login` : "/login")}
            >
              Go to sign in →
            </button>
            <p className="mt-3 text-xs text-slate-400">
              Do not know the password? Ask the platform owner for it, or
              use “Forgot password?” on the sign-in page to set a new one.
            </p>
          </Card>
        </div>
      ) : (
      <div className="max-w-md">
        <Card>
          <form onSubmit={accept} className="space-y-3">
            <div>
              <label className={labelCls}>Email (from your invite)</label>
              <input className={inputCls} value={invite.email} disabled />
            </div>
            <div>
              <label className={labelCls}>Choose a password</label>
              <PasswordInput value={password} onChange={setPassword} autoComplete="new-password" />
            </div>
            <div>
              <label className={labelCls}>Repeat password</label>
              <PasswordInput value={confirm} onChange={setConfirm} autoComplete="new-password" />
            </div>
            <p className="text-xs text-slate-400">
              Invite expires{" "}
              {new Date(invite.expires_at).toLocaleDateString(undefined, {
                day: "numeric",
                month: "short",
                year: "numeric",
              })}
              .
            </p>
            <button className={btnCls} disabled={busy}>
              Create my login
            </button>
          </form>
        </Card>
      </div>
      )}
    </div>
  );
}
