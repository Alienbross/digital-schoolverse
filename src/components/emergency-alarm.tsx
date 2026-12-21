"use client";

// Emergency alarm - receiver overlay + admin sender (migration 0054).
//
// Receiver: mounted once in the app shell for every signed-in role.
// Polls every 15 seconds (plus on focus / tab visible) for an
// active alarm in the user's school they have not acknowledged.
// On one: full-screen red overlay over the whole app, looping
// two-tone siren (Web Audio, no audio file), vibration loop where
// the device supports it. Browsers only allow sound after the user
// has interacted with the page in that session - if sound is
// blocked, a big "Tap to hear alarm" button starts it. The
// acknowledge button stops everything and records the ack.
// The sender never alarms themselves. Before migration 0054 runs
// the poll simply finds nothing.

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import {
  acknowledgeAlarm,
  endAlarm,
  fetchAckCount,
  fetchActiveAlarm,
  hasAcked,
  sendEmergencyAlarm,
  type EmergencyAlarm,
} from "@/lib/emergency-alarm";

const POLL_MS = 15_000;
const VIBRATE_PATTERN = [500, 200, 500, 200, 1000];

function useSiren(active: boolean) {
  const ctxRef = useRef<AudioContext | null>(null);
  const nodesRef = useRef<{ osc: OscillatorNode; gain: GainNode; timer: number } | null>(null);
  const [soundBlocked, setSoundBlocked] = useState(false);

  const stop = useCallback(() => {
    if (nodesRef.current) {
      window.clearInterval(nodesRef.current.timer);
      try {
        nodesRef.current.osc.stop();
      } catch {
        /* already stopped */
      }
      nodesRef.current = null;
    }
    if ("vibrate" in navigator) navigator.vibrate(0);
  }, []);

  const start = useCallback(async () => {
    if ("vibrate" in navigator) navigator.vibrate(VIBRATE_PATTERN);
    try {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AC) return;
      ctxRef.current ??= new AC();
      const ctx = ctxRef.current;
      await ctx.resume();
      if (ctx.state !== "running") {
        setSoundBlocked(true);
        return;
      }
      setSoundBlocked(false);
      if (nodesRef.current) return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "square";
      osc.frequency.value = 700;
      gain.gain.value = 0.18;
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      let high = false;
      const timer = window.setInterval(() => {
        high = !high;
        osc.frequency.setValueAtTime(high ? 950 : 700, ctx.currentTime);
        if ("vibrate" in navigator) navigator.vibrate(VIBRATE_PATTERN);
      }, 600);
      nodesRef.current = { osc, gain, timer };
    } catch {
      setSoundBlocked(true);
    }
  }, []);

  useEffect(() => {
    if (active) {
      void start();
    } else {
      stop();
      setSoundBlocked(false);
    }
    return stop;
  }, [active, start, stop]);

  return { soundBlocked, startSound: start };
}

export function EmergencyAlarmOverlay() {
  const { profile, schoolId, pathSchool } = useAuth();
  const [alarm, setAlarm] = useState<EmergencyAlarm | null>(null);
  const dismissedRef = useRef<Set<string>>(new Set());
  const { soundBlocked, startSound } = useSiren(Boolean(alarm));

  const check = useCallback(async () => {
    if (!profile || !schoolId) return;
    const active = await fetchActiveAlarm(schoolId);
    if (
      !active ||
      active.sender_id === profile.id ||
      dismissedRef.current.has(active.id)
    ) {
      setAlarm((cur) => (cur && active && cur.id === active.id ? cur : null));
      return;
    }
    if (await hasAcked(active.id, profile.id)) {
      dismissedRef.current.add(active.id);
      setAlarm(null);
      return;
    }
    setAlarm(active);
  }, [profile, schoolId]);

  useEffect(() => {
    if (!profile || !schoolId) return;
    void check();
    const timer = window.setInterval(() => void check(), POLL_MS);
    const onWake = () => {
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", onWake);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("focus", onWake);
    };
  }, [check, profile, schoolId]);

  if (!alarm || !profile) return null;

  const acknowledge = () => {
    dismissedRef.current.add(alarm.id);
    setAlarm(null);
    void acknowledgeAlarm(alarm.id, profile.id);
  };

  return (
    <div
      role="alertdialog"
      aria-label={`Emergency alarm: ${alarm.title}`}
      className="dsv-alarm-pulse fixed inset-0 z-[9999] flex flex-col items-center justify-center bg-red-700 px-6 py-10 text-center text-white"
    >
      <p className="text-sm font-bold uppercase tracking-[0.3em]">Emergency alarm</p>
      {pathSchool?.name && (
        <p className="mt-2 text-base font-semibold text-white/90">{pathSchool.name}</p>
      )}
      <h1 className="mt-4 max-w-2xl text-4xl font-extrabold leading-tight sm:text-5xl">
        {alarm.title}
      </h1>
      <p className="mt-4 max-w-2xl whitespace-pre-wrap text-xl font-medium leading-relaxed">
        {alarm.message}
      </p>
      <p className="mt-4 text-sm text-white/80">
        Sent{" "}
        {new Date(alarm.created_at).toLocaleTimeString([], {
          hour: "numeric",
          minute: "2-digit",
        })}
      </p>
      {soundBlocked && (
        <button
          type="button"
          onClick={() => void startSound()}
          className="mt-8 rounded-2xl bg-white px-8 py-4 text-xl font-extrabold text-red-700 shadow-lg"
        >
          Tap to hear alarm
        </button>
      )}
      <button
        type="button"
        onClick={acknowledge}
        className="mt-6 rounded-2xl border-4 border-white bg-red-900 px-8 py-4 text-xl font-extrabold text-white shadow-lg"
      >
        I understand - stop alarm
      </button>
    </div>
  );
}

/** Admin sender + active-alarm status. Rendered on the School News
 *  page in admin mode only. */
export function EmergencyAlarmSender({ schoolId }: { schoolId: string }) {
  const { profile } = useAuth();
  const [title, setTitle] = useState("Emergency alert");
  const [message, setMessage] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [msg, setMsg] = useState("");
  const [active, setActive] = useState<EmergencyAlarm | null>(null);
  const [ackCount, setAckCount] = useState<number | null>(null);
  const [ending, setEnding] = useState(false);

  const refresh = useCallback(async () => {
    if (!schoolId) return;
    const current = await fetchActiveAlarm(schoolId);
    setActive(current);
    setAckCount(current ? await fetchAckCount(current.id) : null);
  }, [schoolId]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  if (!profile || !schoolId) return null;

  const send = async () => {
    if (sending) return;
    setSending(true);
    setMsg("");
    const result = await sendEmergencyAlarm({
      schoolId,
      senderId: profile.id,
      title,
      message,
    });
    setSending(false);
    setConfirming(false);
    if (!result.ok) {
      setMsg(result.error ?? "Alarm could not be sent.");
      return;
    }
    setMessage("");
    setMsg(
      `Emergency alarm sent to everyone in the school (${result.notified ?? 0} people). Open apps alarm now; phones get an urgent push.`,
    );
    void refresh();
  };

  const end = async () => {
    if (!active || ending) return;
    setEnding(true);
    const result = await endAlarm(active.id);
    setEnding(false);
    if (!result.ok) {
      setMsg("Alarm could not be ended - try again.");
      return;
    }
    setMsg("Alarm ended.");
    void refresh();
  };

  return (
    <section className="mb-6 rounded-2xl border-2 border-red-300 bg-red-50 p-4 dark:border-red-800 dark:bg-red-950/40">
      <h2 className="text-base font-extrabold text-red-700 dark:text-red-300">
        Emergency alarm
      </h2>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
        Alarms every teacher, student and parent in the school: full-screen
        siren in the open app, urgent push on phones. Sound follows each
        phone&apos;s settings - silent or Do Not Disturb cannot be overridden.
      </p>

      {active ? (
        <div className="mt-3 rounded-xl bg-red-700 px-4 py-3 text-white">
          <p className="font-bold">Alarm active: {active.title}</p>
          <p className="mt-0.5 text-sm text-white/90">{active.message}</p>
          <p className="mt-1 text-sm text-white/80">
            Sent{" "}
            {new Date(active.created_at).toLocaleTimeString([], {
              hour: "numeric",
              minute: "2-digit",
            })}
            {ackCount !== null && ` - ${ackCount} acknowledged`}
            {" - ends on its own after 30 minutes"}
          </p>
          <button
            type="button"
            onClick={() => void end()}
            disabled={ending}
            className="mt-3 rounded-lg bg-white px-4 py-2 text-sm font-extrabold text-red-700 disabled:opacity-50"
          >
            {ending ? "Ending..." : "End alarm now"}
          </button>
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={120}
            aria-label="Alarm title"
            className="w-full rounded-lg border border-red-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900"
          />
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            maxLength={500}
            rows={3}
            placeholder="What must everyone do? Example: All classes move to the assembly field now."
            aria-label="Alarm message"
            className="w-full rounded-lg border border-red-300 bg-white px-3 py-2 text-sm text-slate-900"
          />
          {!confirming ? (
            <button
              type="button"
              disabled={!message.trim()}
              onClick={() => setConfirming(true)}
              className="rounded-lg bg-red-700 px-5 py-2.5 text-sm font-extrabold text-white disabled:opacity-50"
            >
              Send emergency alarm to everyone
            </button>
          ) : (
            <div className="rounded-xl border border-red-400 bg-white p-3 dark:bg-red-950">
              <p className="text-sm font-bold text-red-700 dark:text-red-300">
                This will alarm every device in the school right now. Send it?
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => void send()}
                  className="rounded-lg bg-red-700 px-5 py-2.5 text-sm font-extrabold text-white disabled:opacity-50"
                >
                  {sending ? "Sending alarm..." : "Yes - send emergency alarm"}
                </button>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => setConfirming(false)}
                  className="rounded-lg border border-slate-300 px-5 py-2.5 text-sm font-semibold text-slate-700 dark:text-slate-200"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {msg && <p className="mt-3 text-sm font-semibold text-red-700 dark:text-red-300">{msg}</p>}
    </section>
  );
}
