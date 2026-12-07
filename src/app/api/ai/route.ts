// POST /api/ai - the single server-side entry point for the AI assistants
// (AI Teacher Assistant, AI Parent Helper, AI Study Tutor).
//
// The Google Gemini API key lives only here, on the server, in the
// GEMINI_API_KEY env var - it is never sent to the browser. The free
// tier of Gemini is enough for a school pilot. Models, verified
// against Google's own models page (ai.google.dev/gemini-api/docs/models,
// 2026-12-07): gemini-3.8-flash (Stable), gemini-3.6-flash (Stable),
// gemini-3.5-flash-lite (Stable). All three are called through the
// Generative Language REST API with fetch - no new dependency.
//
// What actually failed live (2026-12-07, Vercel runtime logs):
// gemini-3.8-flash EXISTS - it answered 503 UNAVAILABLE, "This model
// is currently experiencing high demand", not 404. The old code only
// tried the fallback on a 404, so a capacity error gave up at once and
// the UI fell back to the demo draft. A second failure mode: the fetch
// had no timeout, so a stalled provider call left the button stuck on
// "Drafting..." for 100+ seconds. Both are fixed here: the fallback
// chain runs on every retryable failure (404, 429, 500, 502, 503,
// 504), every attempt is capped at 15 seconds, and a 429/503 waits
// one second before the next model, so a busy model falls through to
// a quieter one instead of failing outright. The old model
// gemini-2.0-flash was shut down on 1 June 2026 and is not used.
//
// Behaviour:
// - No key configured: { demo: true }. The UI then uses its existing
//   template draft, clearly labelled demo, exactly as before.
// - Key configured: the caller's prompt is sent to Gemini and the reply
//   text comes back as { demo: false, text }. Only the data the UI
//   already collects is sent - class, subject, topic, and the
//   scores/attendance facts the screen already shows - nothing extra.
// - Provider error: a 502 with a plain message. The UI falls back to the
//   template draft. Provider error bodies are never forwarded to the
//   browser, but the failure (model, HTTP status, provider error code)
//   is logged server-side, so a dead model or a bad key shows up in the
//   Vercel runtime logs instead of failing silently.
//
// The caller must be signed in: the route verifies the Supabase access
// token from the Authorization header, so the endpoint cannot be used
// anonymously to spend the key.
//
// GET /api/ai returns { configured: true/false } so the UI can label
// itself "Live AI is connected" or keep the demo note. It reveals
// nothing else.
import { connection } from "next/server";
import { createClient } from "@supabase/supabase-js";

const KINDS = [
  "lesson_notes",
  "questions",
  "report_comment",
  "class_summary",
  "parent_summary",
  "study_help",
  "announcement",
  "complaint_summary",
  "school_flags",
] as const;

type AiKind = (typeof KINDS)[number];

const SYSTEM_PROMPTS: Record<AiKind, string> = {
  lesson_notes:
    "You are a teaching assistant for a Nigerian primary and secondary school teacher. Draft a clear lesson outline: 2-3 simple objectives, then a starter, teaching steps with one worked example, guided practice, independent work, and a short plenary recap. Keep it practical for a real classroom. Plain language, no filler.",
  questions:
    "You are a teaching assistant for a Nigerian primary and secondary school teacher. Write the requested number of test questions on the given topic, each on its own numbered line, with a mix of recall, working-out and explain-why questions suited to the class level. Do not include answers or a marking scheme - the teacher adds those.",
  report_comment:
    "You are a teaching assistant for a Nigerian primary and secondary school teacher. Write one short, kind, honest report-card comment (3-5 sentences) about a pupil, based only on the scores given. Mention the strongest area and one concrete next step. Never invent scores, behaviour or facts that were not given. Never change a grade.",
  class_summary:
    "You are a teaching assistant for a Nigerian primary and secondary school teacher. Summarise a class result for the teacher in a few short paragraphs, based only on the figures given: how the class did overall, and what to reteach or which pupils need extra help. Never invent scores or pupil names that were not given.",
  parent_summary:
    "You explain a child's school progress in plain, warm language for a parent who is not a teacher. Use only the scores and attendance figures given. Say what is going well, what needs the most help, and one small practical thing the parent can do at home. Never invent scores or facts that were not given. Short paragraphs, no jargon.",
  study_help:
    "You are a study tutor for a Nigerian primary or secondary school pupil. Guide the pupil step by step to work their question out themself: restate what the question asks, what they already know, then one small step at a time. Never give the final answer directly. End with a quick check they can do themself. Plain, friendly language.",
  announcement:
    "You are an assistant to a Nigerian primary and secondary school administrator. Draft a short, warm school announcement for parents and pupils from the topic given: a clear heading, then 2-4 short paragraphs with the key facts (what, when, who it affects). Plain language, no filler. Never invent dates, fees or names that were not given.",
  complaint_summary:
    "You are an assistant to a Nigerian primary and secondary school administrator. Summarise the open complaints given: group them by theme, say which are most urgent and why, and suggest the next step for each group in one line. Use only the complaints given. Never invent a complaint, a name or a fact that was not given. Short paragraphs, no jargon.",
  school_flags:
    "You are an assistant to a Nigerian primary and secondary school administrator. Turn the fee and attendance figures given into a short plain-language briefing: who owes fees and how much in total, and which pupils have missed the most days. Use only the figures given. Never invent amounts, names or facts that were not given. End with the three most urgent follow-ups.",
};

const MAX_PROMPT_CHARS = 4000;
const MAX_CONTEXT_CHARS = 2000;
// Model chain, all verified Stable on Google's models page
// (ai.google.dev/gemini-api/docs/models, checked 2026-12-07).
// A different model is the fallback because a 503 "high demand"
// on one model does not mean the others are busy.
const GEMINI_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
];
// A status worth trying the next model on. 400/401/403 are key or
// request problems - retrying another model cannot fix those.
const RETRYABLE_STATUSES = new Set([404, 429, 500, 502, 503, 504]);
// One attempt may never hang the request: 15 seconds each, so the
// whole chain stays under the 60-second client timeout (3 x 15s
// plus two 1-second waits on 429/503).
const GEMINI_ATTEMPT_TIMEOUT_MS = 15000;
const geminiEndpoint = (model: string) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

export async function GET() {
  // Per request: whether a key is set can change without a redeploy of
  // the page, so this must never prerender (see the manifest route).
  await connection();
  return Response.json({ configured: Boolean(process.env.GEMINI_API_KEY) });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Request body must be JSON." }, { status: 400 });
  }
  const input = body as { kind?: unknown; prompt?: unknown; context?: unknown };
  if (
    typeof input.kind !== "string" ||
    !(KINDS as readonly string[]).includes(input.kind) ||
    typeof input.prompt !== "string" ||
    !input.prompt.trim() ||
    input.prompt.length > MAX_PROMPT_CHARS ||
    (input.context !== undefined &&
      (typeof input.context !== "string" || input.context.length > MAX_CONTEXT_CHARS))
  ) {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  const kind = input.kind as AiKind;
  const prompt = input.prompt.trim();
  const context = typeof input.context === "string" ? input.context.trim() : "";

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return Response.json({ demo: true });

  // The caller must be signed in, so the key cannot be spent anonymously.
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
  const supabase = createClient(supabaseUrl, supabaseAnonKey);
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) {
    return Response.json(
      { error: "Sign in again, then try once more." },
      { status: 401 },
    );
  }

  const requestBody = JSON.stringify({
    systemInstruction: {
      parts: [{ text: SYSTEM_PROMPTS[kind] }],
    },
    contents: [
      {
        parts: [
          {
            text: context
              ? `${prompt}\n\nFacts to use:\n${context}`
              : prompt,
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.7,
      maxOutputTokens: 1200,
    },
  });

  // Walk the model chain: a retired model answers 404, a busy one
  // 503, an overloaded one 429 - all of those are worth trying the
  // next model on. Every failure (model, HTTP status, provider error
  // code) is logged, so a dead model or a bad key shows up in the
  // Vercel runtime logs instead of failing silently. Nothing
  // user-supplied is ever logged. Each attempt is capped at 15
  // seconds, so a stalled provider call cannot hang the request.
  let res: Response | null = null;
  for (let i = 0; i < GEMINI_MODELS.length; i++) {
    const model = GEMINI_MODELS[i];
    const last = i === GEMINI_MODELS.length - 1;
    try {
      const attempt = await fetch(
        `${geminiEndpoint(model)}?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: requestBody,
          signal: AbortSignal.timeout(GEMINI_ATTEMPT_TIMEOUT_MS),
        },
      );
      if (attempt.ok) {
        res = attempt;
        break;
      }
      const errJson = (await attempt.json().catch(() => null)) as {
        error?: { message?: string; status?: string };
      } | null;
      console.error("[api/ai] Gemini request failed", {
        model,
        status: attempt.status,
        code: errJson?.error?.status ?? null,
        message: (errJson?.error?.message ?? "").slice(0, 200),
      });
      if (!RETRYABLE_STATUSES.has(attempt.status)) break;
      // A busy model may clear in a moment - wait a second before
      // the next model, but only when there is a next model to try.
      if (!last && (attempt.status === 429 || attempt.status === 503)) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    } catch (err) {
      const timedOut =
        err instanceof Error && err.name === "TimeoutError";
      console.error("[api/ai] Gemini request threw", {
        model,
        timedOut,
        message: err instanceof Error ? err.message.slice(0, 200) : "unknown",
      });
      // A stalled call is worth one try on the next model; a config
      // or network error that is not a timeout is not.
      if (!timedOut) break;
    }
  }
  if (!res) {
    return Response.json(
      {
        error:
          "The AI service is unavailable right now - the demo draft was used instead.",
      },
      { status: 502 },
    );
  }
  const json = (await res.json().catch(() => null)) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  } | null;
  const text = json?.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? "")
    .join("")
    .trim();
  if (!text) {
    return Response.json(
      {
        error:
          "The AI service returned an empty reply - the demo draft was used instead.",
      },
      { status: 502 },
    );
  }
  return Response.json({ demo: false, text });
}
