// Parent questionnaire and suggestion box (migration 0036).
//
// Admin mode: create questionnaires (title + short-answer
// questions), open / close them, read answers, read suggestions
// and reply to them.
// Parent mode: answer the school's Active questionnaires and write
// suggestions, then read the admin's replies.

"use client";

import { useEffect, useState } from "react";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { useAuth, useCanManage } from "@/lib/auth";
import { btnCls, Card, ConfigBanner, inputCls, labelCls, PageHeader } from "@/components/ui";

export type Questionnaire = {
  id: string;
  school_id: string;
  title: string;
  questions: string[];
  status: string;
  created_at: string;
};

export type QuestionnaireAnswer = {
  id: string;
  questionnaire_id: string;
  parent_id: string;
  student_id: string | null;
  answers: Record<string, string>;
  created_at: string;
};

export type Suggestion = {
  id: string;
  school_id: string;
  parent_id: string;
  student_id: string | null;
  suggestion: string;
  reply: string | null;
  status: string;
  created_at: string;
  replied_at: string | null;
};

export default function Questionnaires({
  schoolId,
  parentId,
  parentName,
  childOptions,
  mode,
}: {
  schoolId: string;
  parentId?: string | null;
  parentName?: string;
  childOptions?: { id: string; label: string }[];
  mode: "admin" | "parent";
}) {
  const { profile } = useAuth();
  const canManage = useCanManage();
  const isAdmin = mode === "admin" && canManage;
  const [questionnaires, setQuestionnaires] = useState<Questionnaire[]>([]);
  const [answers, setAnswers] = useState<QuestionnaireAnswer[]>([]);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [parents, setParents] = useState<{ id: string; first_name: string; last_name: string }[]>([]);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  // New questionnaire form (admin).
  const [title, setTitle] = useState("");
  const [questionDraft, setQuestionDraft] = useState("");
  const [questions, setQuestions] = useState<string[]>([]);
  // Answer form (parent): one text answer per question.
  const [answerFor, setAnswerFor] = useState("");
  const [answerTexts, setAnswerTexts] = useState<Record<number, string>>({});
  const [answerChild, setAnswerChild] = useState("");
  // Suggestion form (parent).
  const [suggestionText, setSuggestionText] = useState("");
  const [suggestionChild, setSuggestionChild] = useState("");
  // Reply form (admin).
  const [replyFor, setReplyFor] = useState("");
  const [replyText, setReplyText] = useState("");
  const [viewAnswersFor, setViewAnswersFor] = useState("");

  const load = async () => {
    if (!schoolId) return;
    const { data: q } = await supabase
      .from("parent_questionnaires")
      .select("*")
      .eq("school_id", schoolId)
      .order("created_at", { ascending: false });
    setQuestionnaires(((q as Questionnaire[] | null) ?? []).map((r) => ({
      ...r,
      questions: Array.isArray(r.questions) ? (r.questions as string[]) : [],
    })));
    const { data: a } = await supabase
      .from("parent_questionnaire_answers")
      .select("*")
      .eq("school_id", schoolId)
      .order("created_at", { ascending: false });
    setAnswers((a as QuestionnaireAnswer[] | null) ?? []);
    const { data: s } = await supabase
      .from("parent_suggestions")
      .select("*")
      .eq("school_id", schoolId)
      .order("created_at", { ascending: false });
    setSuggestions((s as Suggestion[] | null) ?? []);
    const { data: p } = await supabase
      .from("parents")
      .select("id, first_name, last_name")
      .eq("school_id", schoolId)
      .order("last_name");
    setParents((p as typeof parents | null) ?? []);
  };

  useEffect(() => {
    if (isSupabaseConfigured) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schoolId]);

  const parentLabel = (id: string) => {
    if (parentId === id) return parentName ?? "You";
    const p = parents.find((x) => x.id === id);
    return p ? `${p.first_name} ${p.last_name}` : "A parent";
  };
  const childLabel = (id: string | null) =>
    (childOptions ?? []).find((c) => c.id === id)?.label ?? "";

  const createQuestionnaire = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || questions.length === 0) {
      setMsg("Give the questionnaire a title and at least one question.");
      return;
    }
    setBusy(true);
    const { error } = await supabase.from("parent_questionnaires").insert({
      school_id: schoolId,
      title: title.trim(),
      questions,
      status: "Draft",
      created_by: profile?.id ?? null,
    });
    setMsg(error ? `Could not create: ${error.message}` : "Questionnaire created as a draft - set it Active when parents should see it.");
    setBusy(false);
    if (!error) {
      setTitle("");
      setQuestions([]);
      load();
    }
  };

  const setStatus = async (id: string, status: string) => {
    const { error } = await supabase
      .from("parent_questionnaires")
      .update({ status })
      .eq("id", id);
    setMsg(error ? `Could not change: ${error.message}` : `Questionnaire ${status.toLowerCase()}.`);
    if (!error) load();
  };

  const submitAnswer = async (q: Questionnaire) => {
    if (!parentId) return;
    const filled: Record<string, string> = {};
    q.questions.forEach((_, i) => {
      const v = (answerTexts[i] ?? "").trim();
      if (v) filled[String(i)] = v;
    });
    if (Object.keys(filled).length === 0) {
      setMsg("Write at least one answer before submitting.");
      return;
    }
    setBusy(true);
    const { error } = await supabase.from("parent_questionnaire_answers").upsert(
      {
        questionnaire_id: q.id,
        school_id: schoolId,
        parent_id: parentId,
        student_id: answerChild || null,
        answers: filled,
      },
      { onConflict: "questionnaire_id,parent_id" },
    );
    setMsg(error ? `Could not submit: ${error.message}` : "Your answers are submitted - thank you.");
    setBusy(false);
    if (!error) {
      setAnswerFor("");
      setAnswerTexts({});
      load();
    }
  };

  const submitSuggestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parentId || !suggestionText.trim()) {
      setMsg("Write your suggestion first.");
      return;
    }
    setBusy(true);
    const { error } = await supabase.from("parent_suggestions").insert({
      school_id: schoolId,
      parent_id: parentId,
      student_id: suggestionChild || null,
      suggestion: suggestionText.trim(),
      status: "Open",
    });
    setMsg(error ? `Could not send: ${error.message}` : "Suggestion sent - the school admin will read it and can reply.");
    setBusy(false);
    if (!error) {
      setSuggestionText("");
      setSuggestionChild("");
      load();
    }
  };

  const sendReply = async (s: Suggestion) => {
    if (!replyText.trim()) {
      setMsg("Write the reply first.");
      return;
    }
    setBusy(true);
    const { error } = await supabase
      .from("parent_suggestions")
      .update({
        reply: replyText.trim(),
        reply_by: profile?.id ?? null,
        status: "Replied",
        replied_at: new Date().toISOString(),
      })
      .eq("id", s.id);
    setMsg(error ? `Could not reply: ${error.message}` : "Reply sent to the parent.");
    setBusy(false);
    if (!error) {
      setReplyFor("");
      setReplyText("");
      load();
    }
  };

  const visibleToParent = isAdmin
    ? questionnaires
    : questionnaires.filter((q) => q.status === "Active");
  const myAnswers = answers.filter((a) => a.parent_id === parentId);
  const mySuggestions = suggestions.filter((s) => s.parent_id === parentId);

  return (
    <div>
      {isAdmin && <ConfigBanner />}
      {isAdmin && (
        <PageHeader title="Parent questionnaires" sub="Ask parents questions, read their answers, and reply to their suggestions." />
      )}
      {msg && <p className="mb-4 text-sm font-medium text-royal">{msg}</p>}

      {isAdmin && (
        <Card>
          <h2 className="mb-1 font-semibold">New questionnaire</h2>
          <p className="mb-3 text-sm text-slate-500">
            Questions take short answers. A new questionnaire starts as a
            draft - set it Active when parents should see it.
          </p>
          <form onSubmit={createQuestionnaire} className="space-y-3">
            <div>
              <label className={labelCls}>Title</label>
              <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. End of term feedback" />
            </div>
            <div>
              <label className={labelCls}>Add a question</label>
              <div className="flex gap-2">
                <input
                  className={inputCls}
                  value={questionDraft}
                  onChange={(e) => setQuestionDraft(e.target.value)}
                  placeholder="e.g. How is your child finding this term?"
                />
                <button
                  type="button"
                  className={btnCls}
                  onClick={() => {
                    if (!questionDraft.trim()) return;
                    setQuestions((prev) => [...prev, questionDraft.trim()]);
                    setQuestionDraft("");
                  }}
                >
                  Add
                </button>
              </div>
            </div>
            {questions.length > 0 && (
              <ol className="list-decimal space-y-1 pl-5 text-sm">
                {questions.map((q, i) => (
                  <li key={i} className="flex items-center justify-between gap-2">
                    <span>{q}</span>
                    <button type="button" className="font-semibold text-royal" onClick={() => setQuestions((prev) => prev.filter((_, j) => j !== i))}>
                      Remove
                    </button>
                  </li>
                ))}
              </ol>
            )}
            <button className={btnCls} disabled={busy}>Create questionnaire</button>
          </form>
        </Card>
      )}

      <div className="mt-4 space-y-4">
        <Card>
          <h2 className="mb-3 font-semibold">
            {isAdmin ? "Questionnaires" : "Questionnaires from the school"}
          </h2>
          {visibleToParent.length === 0 ? (
            <p className="text-sm text-slate-500">
              {isAdmin ? "No questionnaires yet - create one above." : "No questionnaires from the school right now."}
            </p>
          ) : (
            <ul className="space-y-3">
              {visibleToParent.map((q) => {
                const mine = myAnswers.find((a) => a.questionnaire_id === q.id);
                const qAnswers = answers.filter((a) => a.questionnaire_id === q.id);
                return (
                  <li key={q.id} className="rounded-lg bg-mist px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong>{q.title}</strong>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${q.status === "Active" ? "bg-green-100 text-green-700" : q.status === "Closed" ? "bg-slate-200 text-slate-600" : "bg-amber-100 text-amber-800"}`}>
                        {q.status}
                      </span>
                    </div>
                    <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-slate-600">
                      {q.questions.map((text, i) => (
                        <li key={i}>{text}</li>
                      ))}
                    </ol>
                    {isAdmin && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {q.status !== "Active" && (
                          <button className="font-semibold text-royal text-sm" onClick={() => setStatus(q.id, "Active")}>Set Active</button>
                        )}
                        {q.status === "Active" && (
                          <button className="font-semibold text-royal text-sm" onClick={() => setStatus(q.id, "Closed")}>Close</button>
                        )}
                        <button
                          className="font-semibold text-royal text-sm"
                          onClick={() => setViewAnswersFor(viewAnswersFor === q.id ? "" : q.id)}
                        >
                          {viewAnswersFor === q.id ? "Hide answers" : `Answers (${qAnswers.length})`}
                        </button>
                      </div>
                    )}
                    {isAdmin && viewAnswersFor === q.id && (
                      <ul className="mt-2 space-y-2 text-sm">
                        {qAnswers.length === 0 ? (
                          <li className="text-slate-500">No answers yet.</li>
                        ) : (
                          qAnswers.map((a) => (
                            <li key={a.id} className="rounded-lg bg-white px-3 py-2">
                              <strong>{parentLabel(a.parent_id)}</strong>
                              {a.student_id && childLabel(a.student_id) ? ` · about ${childLabel(a.student_id)}` : ""}
                              <span className="block text-xs text-slate-500">{new Date(a.created_at).toLocaleDateString()}</span>
                              {q.questions.map((text, i) => (
                                <p key={i} className="mt-1 text-slate-600">
                                  <strong>{text}</strong> {a.answers[String(i)] ?? "-"}
                                </p>
                              ))}
                            </li>
                          ))
                        )}
                      </ul>
                    )}
                    {!isAdmin && q.status === "Active" && (
                      <div className="mt-2">
                        {mine && answerFor !== q.id ? (
                          <div>
                            <p className="text-sm font-semibold text-green-700">You have answered this questionnaire.</p>
                            <button className="mt-1 font-semibold text-royal text-sm" onClick={() => { setAnswerFor(q.id); setAnswerTexts(Object.fromEntries(Object.entries(mine.answers).map(([k, v]) => [Number(k), v]))); }}>
                              Change my answers
                            </button>
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {(childOptions ?? []).length > 0 && (
                              <select className={inputCls} value={answerChild} onChange={(e) => setAnswerChild(e.target.value)}>
                                <option value="">- About (optional) -</option>
                                {(childOptions ?? []).map((c) => (
                                  <option key={c.id} value={c.id}>{c.label}</option>
                                ))}
                              </select>
                            )}
                            {q.questions.map((text, i) => (
                              <div key={i}>
                                <label className={labelCls}>{text}</label>
                                <input
                                  className={inputCls}
                                  value={answerTexts[i] ?? ""}
                                  onChange={(e) => setAnswerTexts((prev) => ({ ...prev, [i]: e.target.value }))}
                                />
                              </div>
                            ))}
                            <button className={btnCls} disabled={busy} onClick={() => submitAnswer(q)}>
                              Submit answers
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card>
          <h2 className="mb-1 font-semibold">Suggestion box</h2>
          <p className="mb-3 text-sm text-slate-500">
            {isAdmin
              ? "Suggestions parents have written. Reply to one and the parent sees your reply on their account."
              : "Write a suggestion for the school - the admin reads it and can reply here."}
          </p>
          {!isAdmin && parentId && (
            <form onSubmit={submitSuggestion} className="mb-4 space-y-3">
              {(childOptions ?? []).length > 0 && (
                <select className={inputCls} value={suggestionChild} onChange={(e) => setSuggestionChild(e.target.value)}>
                  <option value="">- About (optional) -</option>
                  {(childOptions ?? []).map((c) => (
                    <option key={c.id} value={c.id}>{c.label}</option>
                  ))}
                </select>
              )}
              <textarea
                className={inputCls}
                rows={3}
                value={suggestionText}
                onChange={(e) => setSuggestionText(e.target.value)}
                placeholder="Your suggestion for the school"
              />
              <button className={btnCls} disabled={busy}>Send suggestion</button>
            </form>
          )}
          {(isAdmin ? suggestions : mySuggestions).length === 0 ? (
            <p className="text-sm text-slate-500">No suggestions yet.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {(isAdmin ? suggestions : mySuggestions).map((s) => (
                <li key={s.id} className="rounded-lg bg-mist px-3 py-2">
                  <p>
                    <strong>{isAdmin ? parentLabel(s.parent_id) : "Your suggestion"}</strong>
                    {s.student_id && childLabel(s.student_id) ? ` · about ${childLabel(s.student_id)}` : ""}
                    <span className="ml-2 text-xs text-slate-500">{new Date(s.created_at).toLocaleDateString()}</span>
                    <span className={`ml-2 rounded-full px-2 py-0.5 text-xs font-semibold ${s.status === "Replied" ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-800"}`}>
                      {s.status}
                    </span>
                  </p>
                  <p className="mt-1 text-slate-600">{s.suggestion}</p>
                  {s.reply && (
                    <p className="mt-2 rounded-lg bg-white px-3 py-2 text-slate-600">
                      <strong>School reply:</strong> {s.reply}
                    </p>
                  )}
                  {isAdmin && s.status === "Open" && (
                    <div className="mt-2">
                      {replyFor === s.id ? (
                        <div className="space-y-2">
                          <textarea className={inputCls} rows={2} value={replyText} onChange={(e) => setReplyText(e.target.value)} placeholder="Reply to this parent" />
                          <button className={btnCls} disabled={busy} onClick={() => sendReply(s)}>Send reply</button>
                        </div>
                      ) : (
                        <button className="font-semibold text-royal" onClick={() => { setReplyFor(s.id); setReplyText(""); }}>
                          Reply
                        </button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
