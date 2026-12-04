// Weekly summaries for parents (migration 0039).
//
// Rule: only urgent things notify parents straight away - sickbay,
// emergency and sent home, the existing alert types in
// src/lib/sickbay.ts, which this file does NOT touch. Everything
// else a teacher records for parents (homework) waits for the
// weekly summary: it is queued here, and once a week the admin
// sends one summary per parent covering that week's items. School
// news does NOT wait: news is meant to be seen when it is posted,
// so src/lib/news.ts notifies parents straight away (migration
// 0045); only homework goes through the digest now.
//
// notifyParentsDigestAware is the routing point: when the school's
// weekly digest is on, parent recipients get a queued item instead
// of an immediate notification; when it is off, they are notified
// straight away, as before. Pupil notifications are never queued.

import { supabase } from "@/lib/supabase";

/** The urgent parent alert kinds - these always notify straight
 *  away and are never queued. This list is fixed: sickbay, emergency
 *  and sent home, the existing alert types. No new urgent type. */
export const URGENT_PARENT_KINDS = ["sickbay"] as const;

/** Monday of the week a date falls in (YYYY-MM-DD). */
export function weekStartOf(dateStr: string): string {
  const d = new Date(`${dateStr}T12:00:00`);
  const day = d.getDay(); // 0 = Sunday
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${dd}`;
}

function todayStr(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${dd}`;
}

/** Is the weekly digest switched on for this school? Default true
 *  (migration 0039); a missing school row reads as on. */
export async function weeklyDigestEnabled(schoolId: string): Promise<boolean> {
  const { data } = await supabase
    .from("schools")
    .select("weekly_digest_enabled")
    .eq("id", schoolId)
    .maybeSingle();
  const row = data as { weekly_digest_enabled?: boolean | null } | null;
  return row?.weekly_digest_enabled !== false;
}

/** Queue one non-urgent item for one parent, for this week. */
export async function queueParentDigestItem(args: {
  schoolId: string;
  parentProfileId: string;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  studentId?: string | null;
}): Promise<{ ok: boolean; error?: string }> {
  const { error } = await supabase.from("parent_digest_items").insert({
    school_id: args.schoolId,
    parent_profile_id: args.parentProfileId,
    kind: args.kind,
    title: args.title,
    body: args.body,
    link: args.link,
    student_id: args.studentId ?? null,
    week_start: weekStartOf(todayStr()),
    delivered: false,
  });
  return error ? { ok: false, error: error.message } : { ok: true };
}

/**
 * Route a parent notification: queue it for the weekly summary when
 * the digest is on, or send it straight away when it is off. Used
 * by the non-urgent notifier for homework (src/lib/homework-reminders.ts).
 * School news used to go through here too; since migration 0045 it
 * notifies straight away instead. Returns how many parents were
 * queued or notified. A queue failure falls back to an immediate
 * notification, so the parent is never left uninformed.
 */
export async function notifyParentsDigestAware(args: {
  schoolId: string;
  parentProfileIds: string[];
  kind: string;
  title: string;
  body: string;
  link: string | null;
}): Promise<{ queued: number; notified: number; error?: string }> {
  if (args.parentProfileIds.length === 0) return { queued: 0, notified: 0 };
  const digestOn = await weeklyDigestEnabled(args.schoolId);
  if (!digestOn) {
    const { data, error } = await supabase.rpc("notify_recipients", {
      p_school_id: args.schoolId,
      p_recipient_ids: args.parentProfileIds,
      p_kind: args.kind,
      p_title: args.title,
      p_body: args.body,
      p_link: args.link,
    });
    if (error) return { queued: 0, notified: 0, error: error.message };
    return { queued: 0, notified: typeof data === "number" ? data : args.parentProfileIds.length };
  }
  let queued = 0;
  let firstError: string | undefined;
  for (const parentProfileId of args.parentProfileIds) {
    const res = await queueParentDigestItem({ ...args, parentProfileId });
    if (res.ok) queued += 1;
    else if (!firstError) firstError = res.error;
  }
  if (queued === 0 && firstError) {
    // Queue failed for everyone: fall back to immediate notify.
    const { data, error } = await supabase.rpc("notify_recipients", {
      p_school_id: args.schoolId,
      p_recipient_ids: args.parentProfileIds,
      p_kind: args.kind,
      p_title: args.title,
      p_body: args.body,
      p_link: args.link,
    });
    if (error) return { queued: 0, notified: 0, error: firstError };
    return { queued: 0, notified: typeof data === "number" ? data : args.parentProfileIds.length };
  }
  return { queued, notified: 0, error: firstError };
}

/** Build one parent's summary text for a week from their queued items. */
function buildDigestText(weekStart: string, items: { kind: string; title: string; body: string }[]): string {
  const lines = [`Your week at school - week starting ${weekStart}.`, ""];
  const groups = new Map<string, { title: string; body: string }[]>();
  for (const item of items) {
    const list = groups.get(item.kind) ?? [];
    list.push(item);
    groups.set(item.kind, list);
  }
  const kindLabel = (kind: string) =>
    kind === "homework" || kind === "homework-evening"
      ? "Homework"
      : kind === "news"
        ? "School news"
        : kind;
  for (const [kind, list] of groups) {
    lines.push(`${kindLabel(kind)}:`);
    for (const item of list) lines.push(`- ${item.title} - ${item.body}`);
    lines.push("");
  }
  lines.push("Urgent alerts (sickbay, emergency, sent home) are always sent straight away and are not part of this summary.");
  return lines.join("\n");
}

/**
 * Send the weekly summaries for one week: one summary per parent
 * with undelivered items, each as one in-portal notification
 * (kind 'weekly-digest', link '/weekly-summaries'). Items are
 * marked delivered, so re-sending the same week sends nothing new.
 */
export async function sendWeeklyDigests(
  schoolId: string,
  weekStart: string,
): Promise<{ sent: number; parents: number; error?: string }> {
  const { data: items, error } = await supabase
    .from("parent_digest_items")
    .select("*")
    .eq("school_id", schoolId)
    .eq("week_start", weekStart)
    .eq("delivered", false)
    .order("created_at");
  if (error) return { sent: 0, parents: 0, error: error.message };
  const rows = (items as { id: string; parent_profile_id: string; kind: string; title: string; body: string }[] | null) ?? [];
  if (rows.length === 0) return { sent: 0, parents: 0 };
  const byParent = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = byParent.get(row.parent_profile_id) ?? [];
    list.push(row);
    byParent.set(row.parent_profile_id, list);
  }
  let sent = 0;
  let firstError: string | undefined;
  for (const [parentProfileId, list] of byParent) {
    const text = buildDigestText(weekStart, list);
    const { error: digestError } = await supabase
      .from("parent_weekly_digests")
      .upsert(
        {
          school_id: schoolId,
          parent_profile_id: parentProfileId,
          week_start: weekStart,
          summary_text: text,
          status: "Sent",
          sent_at: new Date().toISOString(),
        },
        { onConflict: "school_id,parent_profile_id,week_start" },
      );
    if (digestError) {
      if (!firstError) firstError = digestError.message;
      continue;
    }
    const { data: nCount, error: noteError } = await supabase.rpc("notify_recipients", {
      p_school_id: schoolId,
      p_recipient_ids: [parentProfileId],
      p_kind: "weekly-digest",
      p_title: `Your weekly summary - week starting ${weekStart}`,
      p_body: text.slice(0, 120),
      p_link: "/weekly-summaries",
    });
    if (noteError) {
      if (!firstError) firstError = noteError.message;
      continue;
    }
    if (typeof nCount === "number" && nCount > 0) {
      await supabase
        .from("parent_digest_items")
        .update({ delivered: true })
        .in("id", list.map((r) => r.id));
      sent += 1;
    }
  }
  return { sent, parents: byParent.size, error: firstError };
}
