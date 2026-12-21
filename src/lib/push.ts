// Phone push notifications (Web Push) - client side.
//
// - notifyWithPush() is the one way in-portal notifications are
//   written now: it calls the notify_recipients RPC (migration
//   0027) exactly as before, then asks the server route to also
//   push to the recipients' phones. Push is best-effort: a push
//   failure never fails the notification or the action behind it.
// - subscribe/unsubscribe manage this device's push subscription
//   (migration 0053). Permission is only ever asked on a tap,
//   never on page load.
// - The VAPID public key comes from NEXT_PUBLIC_VAPID_PUBLIC_KEY;
//   without it push simply stays off and everything else works.

import { supabase } from "@/lib/supabase";

export type NotifyArgs = {
  schoolId: string;
  recipientIds: string[];
  kind: string;
  title: string;
  body: string;
  link: string | null;
  /** Emergency alarm id (0054): makes the push stay on screen with
   *  a long vibration. The server verifies the alarm is real and
   *  active before honouring it. */
  alarmId?: string;
};

/** Write in-portal notifications, then push to recipients' phones. */
export async function notifyWithPush(
  args: NotifyArgs,
): Promise<{ data: number | null; error: { message: string } | null }> {
  const { data, error } = await supabase.rpc("notify_recipients", {
    p_school_id: args.schoolId,
    p_recipient_ids: args.recipientIds,
    p_kind: args.kind,
    p_title: args.title,
    p_body: args.body,
    p_link: args.link,
  });
  if (!error) {
    void requestPush(args.schoolId, args.recipientIds, args.title, args.alarmId);
  }
  return {
    data: typeof data === "number" ? data : null,
    error: error ? { message: error.message } : null,
  };
}

/** Ask the server to push a just-written notification. Fire and
 *  forget - the in-portal row is the record. */
export async function requestPush(
  schoolId: string,
  recipientIds: string[],
  title: string,
  alarmId?: string,
): Promise<void> {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) return;
    await fetch("/api/push/send", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ schoolId, recipientIds, title, alarmId }),
    });
  } catch {
    // Push is a bonus on top of the in-portal notification.
  }
}

/** Send a test push to my own devices only. */
export async function sendTestPush(): Promise<{ ok: boolean; error?: string }> {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) return { ok: false, error: "Sign in again, then try once more." };
    const res = await fetch("/api/push/send", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ test: true }),
    });
    const out = (await res.json().catch(() => ({}))) as {
      sent?: number;
      error?: string;
    };
    if (!res.ok) return { ok: false, error: out.error ?? "Test could not be sent." };
    if (!out.sent) {
      return {
        ok: false,
        error: "No device is turned on yet - turn on phone notifications first.",
      };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "Test could not be sent - check your connection." };
  }
}

// ---------------------------------------------------------------- device state

export type PushState =
  | "unsupported" // no service worker / PushManager in this browser
  | "ios-not-installed" // iPhone/iPad Safari, app not on home screen yet
  | "denied" // permission blocked in browser settings
  | "off" // supported, not subscribed on this device
  | "on"; // subscribed on this device

function isIOS(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone ===
      true
  );
}

export function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export async function getPushState(): Promise<PushState> {
  if (!pushSupported()) {
    return isIOS() && !isStandalone() ? "ios-not-installed" : "unsupported";
  }
  if (Notification.permission === "denied") return "denied";
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    return sub ? "on" : "off";
  } catch {
    return "off";
  }
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Turn push on for this device. Call only from a tap. */
export async function subscribePush(
  profileId: string,
  schoolId: string | null,
): Promise<{ ok: boolean; error?: string }> {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  if (!publicKey) {
    return { ok: false, error: "Phone notifications are not set up yet." };
  }
  if (!pushSupported()) {
    return { ok: false, error: "This browser does not support phone notifications." };
  }
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      return {
        ok: false,
        error:
          "Notifications are blocked for this site. Allow them in your browser settings, then try again.",
      };
    }
    const reg = await navigator.serviceWorker.ready;
    const sub =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
      }));
    const json = sub.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
      return { ok: false, error: "This device could not be registered." };
    }
    const { error } = await supabase.from("push_subscriptions").upsert(
      {
        profile_id: profileId,
        school_id: schoolId,
        endpoint: json.endpoint,
        p256dh: json.keys.p256dh,
        auth: json.keys.auth,
        user_agent: navigator.userAgent.slice(0, 300),
      },
      { onConflict: "endpoint" },
    );
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not turn on notifications on this device." };
  }
}

/** Turn push off for this device. */
export async function unsubscribePush(): Promise<{ ok: boolean; error?: string }> {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await supabase
        .from("push_subscriptions")
        .delete()
        .eq("endpoint", sub.endpoint);
      await sub.unsubscribe();
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not turn off notifications on this device." };
  }
}
