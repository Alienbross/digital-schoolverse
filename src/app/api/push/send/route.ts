// POST /api/push/send - phone push notifications (Web Push).
//
// The VAPID private key lives only here, on the server, in the
// VAPID_PRIVATE_KEY env var (public half:
// NEXT_PUBLIC_VAPID_PUBLIC_KEY). Without the keys the route
// answers { sent: 0, configured: false } and the portal keeps its
// in-portal-only behaviour exactly as before.
//
// Two modes, both require a signed-in caller (Supabase access
// token in the Authorization header):
// - { schoolId, recipientIds, title }: push a notification that
//   was just written in-portal. The push_targets RPC (migration
//   0053) only returns subscriptions for recipients who really got
//   that exact title in that school in the last 15 minutes, and
//   the body/link come from the stored row - so this can never be
//   used as an open relay.
// - { test: true }: push a test message to the caller's own
//   devices only (RLS own-rows read).
//
// Subscriptions the push service reports gone (404/410) are
// pruned so dead devices do not pile up.

import { connection } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import * as webpush from "web-push";

const MAX_RECIPIENTS = 2000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Target = {
  subscription_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  body: string;
  link: string | null;
  slug?: string | null;
};

export async function GET() {
  await connection();
  return Response.json({
    configured: Boolean(
      process.env.VAPID_PRIVATE_KEY &&
        process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
    ),
  });
}

async function deliver(
  supabase: SupabaseClient,
  targets: Target[],
  title: string,
  alarmId?: string,
): Promise<number> {
  // Emergency alarm (0054): stays on screen until dismissed, long
  // vibration, re-alerts. Sound still follows the phone settings -
  // silent / Do Not Disturb cannot be overridden by web push.
  const payloadFor = (t: Target) =>
    JSON.stringify({
      title,
      body: t.body,
      link:
        t.slug && t.link && t.link !== "/"
          ? `/${t.slug}${t.link}`
          : t.slug
            ? `/${t.slug}`
            : (t.link ?? "/"),
      icon: "/icons/icon-192.png",
      ...(alarmId
        ? {
            requireInteraction: true,
            renotify: true,
            tag: `emergency-${alarmId}`,
            vibrate: [500, 200, 500, 200, 1000, 200, 500, 200, 500],
          }
        : {}),
    });
  let sent = 0;
  await Promise.all(
    targets.map(async (t) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: t.endpoint,
            keys: { p256dh: t.p256dh, auth: t.auth },
          },
          payloadFor(t),
          { TTL: alarmId ? 60 * 30 : 60 * 60 * 24, urgency: "high" },
        );
        sent += 1;
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          await supabase.rpc("prune_push_subscription", {
            p_id: t.subscription_id,
          });
        }
      }
    }),
  );
  return sent;
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Request body must be JSON." }, { status: 400 });
  }
  const input = body as {
    test?: unknown;
    schoolId?: unknown;
    recipientIds?: unknown;
    title?: unknown;
    alarmId?: unknown;
  };

  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  if (!privateKey || !publicKey) {
    return Response.json({ sent: 0, configured: false });
  }

  const authHeader = request.headers.get("authorization") ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!token || !supabaseUrl || !supabaseAnonKey) {
    return Response.json(
      { error: "Sign in again, then try once more." },
      { status: 401 },
    );
  }
  // Caller-scoped client: RLS and the RPC caller checks apply.
  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const { data: userData, error: userError } =
    await supabase.auth.getUser(token);
  if (userError || !userData.user) {
    return Response.json(
      { error: "Sign in again, then try once more." },
      { status: 401 },
    );
  }

  webpush.setVapidDetails(
    "mailto:alien4bross@gmail.com",
    publicKey,
    privateKey,
  );

  if (input.test === true) {
    const { data } = await supabase
      .from("push_subscriptions")
      .select("id, endpoint, p256dh, auth")
      .eq("profile_id", userData.user.id);
    const targets: Target[] = (
      (data as
        | { id: string; endpoint: string; p256dh: string; auth: string }[]
        | null) ?? []
    ).map((r) => ({
      subscription_id: r.id,
      endpoint: r.endpoint,
      p256dh: r.p256dh,
      auth: r.auth,
      body: "Phone notifications are working on this device.",
      link: "/",
    }));
    const sent = await deliver(supabase, targets, "Digital SchoolVerse test");
    return Response.json({ sent, configured: true });
  }

  if (
    typeof input.schoolId !== "string" ||
    !UUID_RE.test(input.schoolId) ||
    !Array.isArray(input.recipientIds) ||
    input.recipientIds.length === 0 ||
    input.recipientIds.length > MAX_RECIPIENTS ||
    !input.recipientIds.every(
      (r) => typeof r === "string" && UUID_RE.test(r),
    ) ||
    typeof input.title !== "string" ||
    !input.title.trim() ||
    input.title.length > 300
  ) {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }

  const { data, error } = await supabase.rpc("push_targets", {
    p_school_id: input.schoolId,
    p_recipient_ids: input.recipientIds,
    p_title: input.title,
  });
  if (error) {
    return Response.json({ sent: 0, configured: true });
  }
  const targets = (data as Target[] | null) ?? [];
  // Alarm options are honoured only for a real, still-active alarm
  // in this school (RLS: caller must be in the school or owner).
  let alarmId: string | undefined;
  if (typeof input.alarmId === "string" && UUID_RE.test(input.alarmId)) {
    const { data: alarm } = await supabase
      .from("emergency_alarms")
      .select("id")
      .eq("id", input.alarmId)
      .eq("school_id", input.schoolId)
      .is("ended_at", null)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (alarm) alarmId = input.alarmId;
  }
  const sent = await deliver(supabase, targets, input.title, alarmId);
  return Response.json({ sent, configured: true });
}
