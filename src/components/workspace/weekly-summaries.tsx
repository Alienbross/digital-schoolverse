// Weekly summaries for parents (migration 0039).
//
// Admin: see what is queued for each parent this week, and send
// the week's summaries - one per parent, as a single in-portal
// notification each.
// Parent: the weekly summaries sent to them.

"use client";

import { useEffect, useState } from "react";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { useAuth, useCanManage } from "@/lib/auth";
import { sendWeeklyDigests, weekStartOf } from "@/lib/weekly-digest";
import { btnCls, Card, ConfigBanner, inputCls, labelCls, PageHeader } from "@/components/ui";

type DigestItem = {
  id: string;
  parent_profile_id: string;
  kind: string;
  title: string;
  body: string;
  week_start: string;
  delivered: boolean;
  created_at: string;
};

type Digest = {
  id: string;
  parent_profile_id: string;
  week_start: string;
  summary_text: string;
  status: string;
  sent_at: string | null;
};

function todayStr(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${dd}`;
}

export default function WeeklySummaries() {
  const { schoolId, profile, loading: authLoading } = useAuth();
  const canManage = useCanManage();
  const isAdmin = canManage;
  const [week, setWeek] = useState(weekStartOf(todayStr()));
  const [items, setItems] = useState<DigestItem[]>([]);
  const [digests, setDigests] = useState<Digest[]>([]);
  const [parentNames, setParentNames] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    if (!schoolId) return;
    const { data: it } = await supabase
      .from("parent_digest_items")
      .select("*")
      .eq("school_id", schoolId)
      .eq("week_start", week)
      .order("created_at");
    setItems((it as DigestItem[] | null) ?? []);
    const { data: dg } = await supabase
      .from("parent_weekly_digests")
      .select("*")
      .eq("school_id", schoolId)
      .order("week_start", { ascending: false })
      .limit(100);
    setDigests((dg as Digest[] | null) ?? []);
    const { data: profs } = await supabase
      .from("profiles")
      .select("id, display_name, email")
      .eq("school_id", schoolId)
      .eq("role", "parent");
    const names: Record<string, string> = {};
    for (const p of (profs as { id: string; display_name: string | null; email: string }[] | null) ?? []) {
      names[p.id] = p.display_name ?? p.email;
    }
    setParentNames(names);
  };

  useEffect(() => {
    if (isSupabaseConfigured && !authLoading) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, schoolId, week]);

  const send = async () => {
    if (!schoolId) return;
    setBusy(true);
    setMsg("");
    const res = await sendWeeklyDigests(schoolId, week);
    setMsg(
      res.error
        ? `Summaries sent to ${res.sent} parent${res.sent === 1 ? "" : "s"}, but with an error: ${res.error}`
        : res.sent === 0
          ? "Nothing to send for that week - no items are queued."
          : `Weekly summaries sent to ${res.sent} parent${res.sent === 1 ? "" : "s"} - one in-portal notification each.`,
    );
    setBusy(false);
    load();
  };

  const myDigests = profile
    ? digests.filter((d) => d.parent_profile_id === profile.id)
    : [];
  const queuedByParent = new Map<string, DigestItem[]>();
  for (const item of items.filter((i) => !i.delivered)) {
    const list = queuedByParent.get(item.parent_profile_id) ?? [];
    list.push(item);
    queuedByParent.set(item.parent_profile_id, list);
  }

  return (
    <div>
      <ConfigBanner />
      <PageHeader
        title="Weekly summaries"
        sub={
          isAdmin
            ? "Non-urgent parent notifications, held for one weekly summary each. Urgent alerts (sickbay, emergency, sent home) always go straight away."
            : "Your weekly summaries from the school. Urgent alerts (sickbay, emergency, sent home) always come straight away."
        }
      />
      {msg && <p className="mb-4 text-sm font-medium text-royal">{msg}</p>}

      {isAdmin && (
        <Card>
          <h2 className="mb-1 font-semibold">Send this week's summaries</h2>
          <p className="mb-3 text-sm text-slate-500">
            Sends one summary per parent with items queued for the week
            below - one in-portal notification each. Items already sent
            are not sent again.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label className={labelCls}>Week starting (Monday)</label>
              <input className={inputCls} type="date" value={week} onChange={(e) => setWeek(e.target.value)} />
            </div>
            <button className={btnCls} disabled={busy} onClick={send}>
              {busy ? "Sending…" : "Send weekly summaries"}
            </button>
          </div>
          <h3 className="mb-2 mt-4 text-sm font-semibold">
            Queued for this week ({items.filter((i) => !i.delivered).length} items)
          </h3>
          {queuedByParent.size === 0 ? (
            <p className="text-sm text-slate-500">Nothing queued for this week yet.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {[...queuedByParent.entries()].map(([parentId, list]) => (
                <li key={parentId} className="rounded-lg bg-mist px-3 py-2">
                  <strong>{parentNames[parentId] ?? "A parent"}</strong> · {list.length} item{list.length === 1 ? "" : "s"}
                  <ul className="mt-1 list-disc pl-5 text-slate-600">
                    {list.map((item) => (
                      <li key={item.id}>{item.title}</li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      <Card>
        <h2 className="mb-3 font-semibold">{isAdmin ? "Sent summaries" : "My weekly summaries"}</h2>
        {(isAdmin ? digests : myDigests).length === 0 ? (
          <p className="text-sm text-slate-500">
            {isAdmin ? "No weekly summaries sent yet." : "No weekly summaries sent to you yet."}
          </p>
        ) : (
          <ul className="space-y-2 text-sm">
            {(isAdmin ? digests : myDigests).map((d) => (
              <li key={d.id} className="rounded-lg bg-mist px-3 py-2">
                <p>
                  <strong>{isAdmin ? (parentNames[d.parent_profile_id] ?? "A parent") : "Weekly summary"}</strong>
                  <span className="ml-2 text-xs text-slate-500">
                    Week starting {d.week_start}
                    {d.sent_at ? ` · sent ${new Date(d.sent_at).toLocaleDateString()}` : ""}
                  </span>
                </p>
                <p className="mt-1 whitespace-pre-wrap text-slate-600">{d.summary_text}</p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
