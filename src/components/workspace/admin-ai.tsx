"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { useWorkspaceBase } from "@/lib/slug";
import { AiAvatar, AiTypingDots } from "@/components/ai-avatar";
import {
  AI_LIVE_DRAFT_PREFIX,
  AI_LIVE_NOTE,
  fetchAiLive,
  requestAiDraft,
  type AiKind,
} from "@/lib/ai";
import { btnCls, Card, inputCls, labelCls } from "@/components/ui";

type Tool = "announcement" | "complaints" | "flags";

const TOOL_LABEL: Record<Tool, string> = {
  announcement: "Draft announcement",
  complaints: "Summarise complaints",
  flags: "Fee & attendance flags",
};

const KIND_FOR_TOOL: Record<Tool, AiKind> = {
  announcement: "announcement",
  complaints: "complaint_summary",
  flags: "school_flags",
};

const AI_NOTE =
  "Demo draft - no live AI is connected. This is a template draft built from the details you entered. Review it and edit it before sending it out. AI never changes a grade.";

type ComplaintRow = {
  reference: string;
  category: string;
  priority: string;
  subject: string | null;
  details: string | null;
  status: string;
};

/** The school admin's AI assistant - the admin never had one, so
 *  there was no AI or avatar icon anywhere on the admin side. Three
 *  tools, as agreed: draft announcements, summarise open complaints,
 *  and flag fee and attendance issues. Every result is a draft shown
 *  on screen with a Copy button - nothing is sent or saved by the AI. */
export default function AdminAi() {
  const { schoolId } = useAuth();
  const base = useWorkspaceBase();
  const [tool, setTool] = useState<Tool>("announcement");
  const [topic, setTopic] = useState("");
  const [audience, setAudience] = useState("Everybody");
  const [result, setResult] = useState("");
  const [msg, setMsg] = useState("");
  const [aiLive, setAiLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetchAiLive().then(setAiLive);
  }, []);

  const run = async () => {
    if (!schoolId) return;
    setBusy(true);
    setMsg("");
    setResult("");
    try {
      let prompt = "";
      let context = "";
      let demo = "";
      if (tool === "announcement") {
        if (!topic.trim()) {
          setMsg("Type what the announcement is about first.");
          setBusy(false);
          return;
        }
        prompt = `Draft a school announcement about: ${topic.trim()}. Audience: ${audience}.`;
        demo =
          `${topic.trim()}\n\nDear parents and pupils,\n\n` +
          `Please take note of the following: ${topic.trim()}. ` +
          `More details will follow from the school office.\n\nThank you.\n\n- School management`;
      } else if (tool === "complaints") {
        const { data } = await supabase
          .from("complaints")
          .select("reference, category, priority, subject, details, status")
          .eq("school_id", schoolId)
          .neq("status", "Resolved")
          .order("created_at", { ascending: false })
          .limit(20);
        const rows = (data as ComplaintRow[] | null) ?? [];
        if (rows.length === 0) {
          setResult("No open complaints right now - nothing to summarise.");
          setBusy(false);
          return;
        }
        context = rows
          .map(
            (c) =>
              `${c.reference} - ${c.category} - ${c.priority} - ${c.subject ?? "No subject"}: ${(c.details ?? "").slice(0, 200)}`,
          )
          .join("\n");
        prompt = `Summarise these ${rows.length} open complaints for the school admin.`;
        demo =
          `Open complaints (${rows.length}):\n` +
          rows
            .map((c) => `- ${c.reference} · ${c.category} · ${c.priority} · ${c.subject ?? "No subject"}`)
            .join("\n");
      } else {
        // Fee & attendance flags, computed from real records first -
        // the AI then turns them into a plain-language briefing, and
        // the same figures are the demo fallback.
        const { data: bills } = await supabase
          .from("fee_bills")
          .select("student_id, amount")
          .eq("school_id", schoolId);
        const { data: payments } = await supabase
          .from("fee_payments")
          .select("student_id, amount")
          .eq("school_id", schoolId);
        const { data: students } = await supabase
          .from("students")
          .select("id, first_name, last_name")
          .eq("school_id", schoolId);
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
          .toISOString()
          .slice(0, 10);
        const { data: absences } = await supabase
          .from("attendance_records")
          .select("student_id")
          .eq("school_id", schoolId)
          .eq("status", "Absent")
          .gte("record_date", thirtyDaysAgo);
        const billed = new Map<string, number>();
        for (const b of (bills as { student_id: string; amount: number }[] | null) ?? []) {
          billed.set(b.student_id, (billed.get(b.student_id) ?? 0) + Number(b.amount ?? 0));
        }
        const paid = new Map<string, number>();
        for (const p of (payments as { student_id: string; amount: number }[] | null) ?? []) {
          paid.set(p.student_id, (paid.get(p.student_id) ?? 0) + Number(p.amount ?? 0));
        }
        const nameOf = (id: string) => {
          const s = (students as { id: string; first_name: string; last_name: string }[] | null)?.find(
            (x) => x.id === id,
          );
          return s ? `${s.first_name} ${s.last_name}` : id;
        };
        const owing = [...billed.entries()]
          .map(([id, amount]) => ({ id, owed: amount - (paid.get(id) ?? 0) }))
          .filter((x) => x.owed > 0)
          .sort((a, b) => b.owed - a.owed);
        const totalOwed = owing.reduce((sum, x) => sum + x.owed, 0);
        const absentCounts = new Map<string, number>();
        for (const a of (absences as { student_id: string }[] | null) ?? []) {
          absentCounts.set(a.student_id, (absentCounts.get(a.student_id) ?? 0) + 1);
        }
        const absent = [...absentCounts.entries()]
          .map(([id, days]) => ({ id, days }))
          .sort((a, b) => b.days - a.days)
          .slice(0, 10);
        context =
          `Pupils owing fees: ${owing.length}, total owed ₦${totalOwed.toLocaleString()}. ` +
          owing
            .slice(0, 10)
            .map((x) => `${nameOf(x.id)} owes ₦${x.owed.toLocaleString()}`)
            .join("; ") +
          `. Absences in the last 30 days: ` +
          (absent.length === 0
            ? "none recorded."
            : absent.map((x) => `${nameOf(x.id)} - ${x.days} day(s)`).join("; ") + ".");
        prompt = "Flag the fee and attendance issues for the school admin.";
        demo =
          `Fee & attendance flags\n\n` +
          `Fees owed: ${owing.length} pupil(s), ₦${totalOwed.toLocaleString()} in total.\n` +
          (owing.length === 0
            ? "Nobody owes fees.\n"
            : owing.slice(0, 10).map((x) => `- ${nameOf(x.id)} - ₦${x.owed.toLocaleString()}`).join("\n") + "\n") +
          `Absences in the last 30 days:\n` +
          (absent.length === 0
            ? "None recorded."
            : absent.map((x) => `- ${nameOf(x.id)} - ${x.days} day(s)`).join("\n"));
      }
      const ai = await requestAiDraft({ kind: KIND_FOR_TOOL[tool], prompt, context });
      const content =
        ai.demo === false && ai.text
          ? `${AI_LIVE_DRAFT_PREFIX}\n\n${ai.text}`
          : demo;
      setResult(content);
      if (ai.demo === false && ai.text === null) {
        setMsg(`${ai.error} Demo draft shown below - review it before using it.`);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <div className="mb-1 flex items-center gap-2">
          <AiAvatar schoolId={schoolId} schoolSlug={base.replace(/^\//, "")} size={40} className={busy ? "dsv-avatar-bob" : ""} />
          <h2 className="font-semibold">AI Assistant</h2>
          {busy && <AiTypingDots />}
        </div>
        <p className="mb-3 text-sm text-slate-500">
          Three drafting tools for the school admin. Every result is a{" "}
          <strong>draft</strong> - you review it before anyone sees it, and
          it never changes a grade. {aiLive ? AI_LIVE_NOTE : AI_NOTE}
        </p>
        <div className="mb-3 flex flex-wrap gap-2">
          {(Object.keys(TOOL_LABEL) as Tool[]).map((k) => (
            <button
              key={k}
              onClick={() => setTool(k)}
              className={`rounded-full px-3 py-1.5 text-sm font-semibold ${tool === k ? "bg-royal text-white" : "border border-line bg-white text-slate-600"}`}
            >
              {TOOL_LABEL[k]}
            </button>
          ))}
        </div>
        {tool === "announcement" && (
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <label className={labelCls}>What is the announcement about?</label>
              <input
                className={inputCls}
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="e.g. Mid-term break starts Friday 12 December"
              />
            </div>
            <div>
              <label className={labelCls}>Audience</label>
              <select className={inputCls} value={audience} onChange={(e) => setAudience(e.target.value)}>
                <option>Everybody</option>
                <option>Parents</option>
                <option>Teachers</option>
                <option>Students</option>
              </select>
            </div>
          </div>
        )}
        {tool !== "announcement" && (
          <p className="text-sm text-slate-500">
            {tool === "complaints"
              ? "Reads your open complaints and sums them up by theme, most urgent first."
              : "Reads real fee bills, payments and the last 30 days of attendance, and flags who needs following up."}
          </p>
        )}
        <button className={`${btnCls} mt-3`} disabled={busy} onClick={() => void run()}>
          {busy ? "Working…" : tool === "announcement" ? "Draft announcement" : tool === "complaints" ? "Summarise complaints" : "Check flags"}
        </button>
        {msg && <p className="mt-3 text-sm font-medium text-royal">{msg}</p>}
      </Card>
      {result && (
        <Card>
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="font-semibold">Draft</h2>
            <button
              className="text-sm font-semibold text-royal"
              onClick={async () => {
                try {
                  await navigator.clipboard?.writeText(result);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                } catch {
                  /* clipboard unavailable - the text is visible to copy by hand */
                }
              }}
            >
              {copied ? "Copied ✓" : "Copy draft"}
            </button>
          </div>
          <p className="whitespace-pre-wrap text-sm">{result}</p>
        </Card>
      )}
    </div>
  );
}
