"use client";

// "Turn on phone notifications" control, shown at the foot of the
// notifications bell panel for every signed-in role. Permission is
// only asked when the button is tapped, never on page load.
// iPhone/iPad: push works only from the installed home-screen app
// (iOS 16.4+), so Safari in the browser gets install guidance
// instead of a button that cannot work.

import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import {
  getPushState,
  sendTestPush,
  subscribePush,
  unsubscribePush,
  type PushState,
} from "@/lib/push";

export default function PushToggle() {
  const { profile } = useAuth();
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    getPushState().then((s) => {
      if (live) setState(s);
    });
    return () => {
      live = false;
    };
  }, []);

  if (!profile || state === null) return null;

  const turnOn = async () => {
    setBusy(true);
    setNote(null);
    const res = await subscribePush(profile.id, profile.school_id ?? null);
    setBusy(false);
    if (res.ok) {
      setState("on");
      setNote("Phone notifications are on for this device.");
    } else {
      setNote(res.error ?? "Could not turn on notifications.");
      setState(await getPushState());
    }
  };

  const turnOff = async () => {
    setBusy(true);
    setNote(null);
    const res = await unsubscribePush();
    setBusy(false);
    if (res.ok) {
      setState("off");
      setNote("Phone notifications are off for this device.");
    } else {
      setNote(res.error ?? "Could not turn off notifications.");
    }
  };

  const test = async () => {
    setBusy(true);
    setNote(null);
    const res = await sendTestPush();
    setBusy(false);
    setNote(
      res.ok
        ? "Test sent - it should arrive on this device in a few seconds."
        : (res.error ?? "Test could not be sent."),
    );
  };

  return (
    <div className="mt-2 border-t border-line px-2 pb-1 pt-2">
      <p className="text-sm font-semibold text-ink">Phone notifications</p>
      {state === "unsupported" && (
        <p className="mt-1 text-xs text-slate-500">
          This browser does not support phone notifications. Try Chrome on
          Android, or install the app on your home screen.
        </p>
      )}
      {state === "ios-not-installed" && (
        <p className="mt-1 text-xs text-slate-500">
          On iPhone and iPad, notifications work from the installed app:
          tap Share, then Add to Home Screen, open the app from there and
          turn notifications on. Needs iOS 16.4 or newer.
        </p>
      )}
      {state === "denied" && (
        <p className="mt-1 text-xs text-slate-500">
          Notifications are blocked for this site in your browser settings.
          Allow notifications for this site there, then come back and turn
          them on.
        </p>
      )}
      {state === "off" && (
        <>
          <p className="mt-1 text-xs text-slate-500">
            Get school alerts on this device even when the portal is closed.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={turnOn}
            className="mt-2 w-full rounded-lg bg-royal px-3 py-2 text-sm font-semibold text-white disabled:opacity-60"
          >
            {busy ? "Turning on..." : "Turn on phone notifications"}
          </button>
        </>
      )}
      {state === "on" && (
        <>
          <p className="mt-1 text-xs text-slate-500">
            On for this device. School alerts will arrive here as phone
            notifications.
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={test}
              className="flex-1 rounded-lg border border-line bg-white px-3 py-2 text-sm font-semibold text-ink disabled:opacity-60"
            >
              Send test
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={turnOff}
              className="flex-1 rounded-lg border border-line bg-white px-3 py-2 text-sm font-semibold text-ink disabled:opacity-60"
            >
              Turn off
            </button>
          </div>
        </>
      )}
      {note && <p className="mt-2 text-xs text-slate-500">{note}</p>}
    </div>
  );
}
