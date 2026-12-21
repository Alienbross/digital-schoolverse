// Emergency alarm broadcast (migration 0054).
//
// A school admin sends an alarm to everyone in the school. Three
// layers, strongest first:
//   1. App open: signed-in users poll for an active unacknowledged
//      alarm and get a full-screen overlay with a siren (see
//      src/components/emergency-alarm.tsx).
//   2. App closed: a high-urgency phone push that stays on screen
//      until dismissed, with a long vibration pattern. The phone
//      still decides sound - silent or Do Not Disturb wins, and no
//      web app can take over the lock screen.
//   3. Bell history: the same notification row as every other
//      alert, so the alarm is still there after it ends.
//
// Before migration 0054 runs, every call here fails soft: the
// overlay simply never shows and the sender reports plainly.

import { supabase } from "@/lib/supabase";
import { notifyWithPush } from "@/lib/push";

export type EmergencyAlarm = {
  id: string;
  school_id: string;
  sender_id: string;
  title: string;
  message: string;
  created_at: string;
  expires_at: string;
  ended_at: string | null;
};

const ALARM_COLS =
  "id, school_id, sender_id, title, message, created_at, expires_at, ended_at";

/** Latest alarm still active in this school, or null. Never throws. */
export async function fetchActiveAlarm(
  schoolId: string,
): Promise<EmergencyAlarm | null> {
  try {
    const { data, error } = await supabase
      .from("emergency_alarms")
      .select(ALARM_COLS)
      .eq("school_id", schoolId)
      .is("ended_at", null)
      .gt("expires_at", new Date().toISOString())
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    return data as EmergencyAlarm;
  } catch {
    return null;
  }
}

export async function hasAcked(alarmId: string, profileId: string): Promise<boolean> {
  try {
    const { data } = await supabase
      .from("alarm_acknowledgements")
      .select("id")
      .eq("alarm_id", alarmId)
      .eq("profile_id", profileId)
      .maybeSingle();
    return Boolean(data);
  } catch {
    return false;
  }
}

export async function acknowledgeAlarm(
  alarmId: string,
  profileId: string,
): Promise<void> {
  try {
    await supabase
      .from("alarm_acknowledgements")
      .upsert(
        { alarm_id: alarmId, profile_id: profileId },
        { onConflict: "alarm_id,profile_id", ignoreDuplicates: true },
      );
  } catch {
    // The overlay still closes locally; the ack is a record, not a gate.
  }
}

export async function fetchAckCount(alarmId: string): Promise<number | null> {
  try {
    const { count, error } = await supabase
      .from("alarm_acknowledgements")
      .select("id", { count: "exact", head: true })
      .eq("alarm_id", alarmId);
    if (error) return null;
    return count ?? 0;
  } catch {
    return null;
  }
}

export async function endAlarm(alarmId: string): Promise<{ ok: boolean; error?: string }> {
  const { error } = await supabase
    .from("emergency_alarms")
    .update({ ended_at: new Date().toISOString() })
    .eq("id", alarmId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/** Send an alarm to everyone active in the school except the sender.
 *  Writes the alarm row first (the overlay source), then the bell +
 *  push fan-out through the existing notify path. */
export async function sendEmergencyAlarm(input: {
  schoolId: string;
  senderId: string;
  title: string;
  message: string;
}): Promise<{ ok: boolean; alarm?: EmergencyAlarm; notified?: number; error?: string }> {
  const title = input.title.trim() || "Emergency alert";
  const message = input.message.trim();
  if (!message) return { ok: false, error: "Write the alarm message first." };

  const { data, error } = await supabase
    .from("emergency_alarms")
    .insert({
      school_id: input.schoolId,
      sender_id: input.senderId,
      title,
      message,
    })
    .select(ALARM_COLS)
    .single();
  if (error || !data) {
    return {
      ok: false,
      error:
        "Alarm could not be sent. If this keeps happening, the emergency alarm setup (migration 0054) may not be switched on yet.",
    };
  }
  const alarm = data as EmergencyAlarm;

  // Everyone active in the school, resolved server-side (0045).
  let notified = 0;
  try {
    const { data: ids } = await supabase.rpc("audience_profile_ids", {
      p_school_id: input.schoolId,
      p_audience: "everybody",
      p_class_ids: [],
    });
    const recipientIds = ((ids as string[] | null) ?? []).filter(
      (id) => id !== input.senderId,
    );
    if (recipientIds.length > 0) {
      const { data: nCount } = await notifyWithPush({
        schoolId: input.schoolId,
        recipientIds,
        kind: "emergency",
        title: `EMERGENCY: ${title}`,
        body: message.slice(0, 200),
        link: "/",
        alarmId: alarm.id,
      });
      notified = nCount ?? recipientIds.length;
    }
  } catch {
    // Alarm row exists, so open apps still alarm; push is best-effort.
  }
  return { ok: true, alarm, notified };
}
