"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/lib/supabase";
import { fetchMyApprovedChildIds } from "@/lib/parent-identity";
import { btnCls, Card, ConfigBanner, inputCls, labelCls, PageHeader } from "@/components/ui";
import { AiAvatar } from "@/components/ai-avatar";
import { useWorkspaceBase } from "@/lib/slug";
import {
  GAME_MODE_LABELS,
  dailySubject,
  isWeekend,
  loadGameMode,
  loadPupilGameModes,
  makeDailyQuestions,
  makeMathsQuestions,
  pickAffairs,
  pickEnglish,
  pupilGamesOpen,
  saveGameMode,
  schoolGamesOpen,
  todayKey,
  type DailySubject,
  type GameMode,
  type QuizQuestion,
} from "@/lib/games";

type WorldId = "maths" | "english" | "affairs";

const WORLDS: { id: WorldId; label: string; tagline: string }[] = [
  { id: "maths", label: "Maths World", tagline: "Add, subtract and multiply - quick thinking wins." },
  { id: "english", label: "English World", tagline: "Grammar, words, spelling and meaning." },
  { id: "affairs", label: "Current Affairs World", tagline: "Nigeria and the world - what is happening around you." },
];

const WORLD_LABEL: Record<WorldId, string> = {
  maths: "Maths",
  english: "English",
  affairs: "Current Affairs",
};

// ---------------------------------------------------------------- game host

const HOST_LINES = [
  "Here is your question - you can do it!",
  "Think carefully, then tap your answer.",
  "You are doing well - keep going!",
  "Take your time. Which one is right?",
  "Nearly there - stay focused!",
];

/** The school's AI avatar as the game host: it presents each
 *  question in a speech bubble and reacts to the answer. Pure CSS
 *  movement (the avatar bob already used on the AI pages), one
 *  small image the portal already loads - nothing heavy. */
function GameHost({
  schoolId,
  schoolSlug,
  line,
  mood = "ask",
  size = 56,
}: {
  schoolId: string | null;
  schoolSlug: string;
  line: string;
  mood?: "ask" | "cheer" | "sad";
  size?: number;
}) {
  return (
    <div className="flex items-start gap-3">
      <div key={mood + line} className={mood === "cheer" ? "dsv-host-pop" : undefined}>
        <AiAvatar
          schoolId={schoolId}
          schoolSlug={schoolSlug}
          size={size}
          className={mood === "sad" ? "opacity-70 grayscale" : "dsv-avatar-bob"}
        />
      </div>
      <div className="relative min-w-0 flex-1 rounded-2xl border border-line bg-mist px-3 py-2">
        <span className="absolute -left-1.5 top-4 h-3 w-3 rotate-45 border-b border-l border-line bg-mist" />
        <p className="relative text-sm font-medium text-ink">{line}</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- progress
//
// Personal progress (levels, badges, stars) lives on the device, so
// games stay fast and work offline. Round scores are also saved to
// the game_scores table (migration 0049) for the class leaderboard.

type SubjectProgress = {
  points: number;
  stars: number;
  rounds: number;
  bestScore: number;
  bestStreak: number;
};

type Progress = {
  maths: SubjectProgress;
  english: SubjectProgress;
  affairs: SubjectProgress;
  dailyDone: string[];
};

const EMPTY_SUBJECT: SubjectProgress = { points: 0, stars: 0, rounds: 0, bestScore: 0, bestStreak: 0 };

function emptyProgress(): Progress {
  return { maths: { ...EMPTY_SUBJECT }, english: { ...EMPTY_SUBJECT }, affairs: { ...EMPTY_SUBJECT }, dailyDone: [] };
}

function progressKey(schoolId: string, profileId: string): string {
  return `dsv-games-${schoolId}-${profileId}`;
}

function loadProgress(schoolId: string, profileId: string): Progress {
  try {
    const raw = localStorage.getItem(progressKey(schoolId, profileId));
    if (!raw) return emptyProgress();
    const parsed = JSON.parse(raw) as Partial<Progress>;
    return {
      maths: { ...EMPTY_SUBJECT, ...(parsed.maths ?? {}) },
      english: { ...EMPTY_SUBJECT, ...(parsed.english ?? {}) },
      affairs: { ...EMPTY_SUBJECT, ...(parsed.affairs ?? {}) },
      dailyDone: Array.isArray(parsed.dailyDone) ? parsed.dailyDone : [],
    };
  } catch {
    return emptyProgress();
  }
}

function saveProgress(schoolId: string, profileId: string, progress: Progress) {
  try {
    localStorage.setItem(progressKey(schoolId, profileId), JSON.stringify(progress));
  } catch {
    /* storage full or blocked - the round still counts on screen */
  }
}

/** 150 points per level. */
export function levelFor(points: number): number {
  return 1 + Math.floor(points / 150);
}

export function badgeFor(level: number): string {
  if (level >= 5) return "Champion";
  if (level >= 3) return "Star";
  return "Rookie";
}

function pointsToNextLevel(points: number): number {
  return levelFor(points) * 150 - points;
}

/** Stars for a finished round, from correct answers out of 10. */
export function starsFor(correct: number): number {
  if (correct >= 9) return 3;
  if (correct >= 7) return 2;
  if (correct >= 4) return 1;
  return 0;
}

type RoundResult = {
  world: WorldId;
  correct: number;
  answered: number;
  score: number;
  stars: number;
  bestStreak: number;
  isDaily: boolean;
};

/** Games are for pupils and parents only - teachers do not play.
 *  They are a premium feature: they open only when the school is on
 *  Premium or Diamond, or when games are switched on singly for the
 *  school. On top of that plan gate they open on Saturday and Sunday
 *  by default; a parent can open them for their own child on
 *  weekdays too, or block them even on weekends. The school admin
 *  and the platform owner do not play either. */
export default function GamesContent() {
  const { schoolId, profile, loading: authLoading } = useAuth();
  const base = useWorkspaceBase();
  const schoolSlug = base.replace(/^\//, "");
  const [open, setOpen] = useState<boolean | null>(null);
  const [reason, setReason] = useState("");
  const [planClosed, setPlanClosed] = useState(false);
  const [playing, setPlaying] = useState<{ world: WorldId; isDaily: boolean; questions: QuizQuestion[] } | null>(null);
  const [progress, setProgress] = useState<Progress>(emptyProgress());
  const [classId, setClassId] = useState<string | null>(null);
  const [childIds, setChildIds] = useState<string[]>([]);

  const role = profile?.role ?? "";
  const isStudent = role === "student";
  const isParent = role === "parent";
  const isBlockedRole = role === "school_admin" || role === "platform_owner" || role === "teacher";
  const studentId = profile?.student_id ?? "";
  const parentId = profile?.parent_id ?? "";
  const profileId = profile?.id ?? "";

  useEffect(() => {
    if (authLoading || !profile) return;
    if (isBlockedRole) {
      setOpen(false);
      setReason("role");
      return;
    }
    (async () => {
      // Plan gate first: Premium / Diamond, or games switched on singly.
      // Parents still see their control panel when the gate is closed -
      // their choices are saved and apply as soon as the school
      // switches games on - but pupils only see the Premium message.
      if (schoolId) {
        const { data: sch } = await supabase
          .from("schools")
          .select("plan, feature_games")
          .eq("id", schoolId)
          .maybeSingle();
        const row = sch as { plan?: string | null; feature_games?: boolean | null } | null;
        if (row && !schoolGamesOpen(row.plan, row.feature_games)) {
          setPlanClosed(true);
          if (isParent) {
            setOpen(true);
            setReason("");
            return;
          }
          setOpen(false);
          setReason("plan");
          return;
        }
      }
      setPlanClosed(false);
      // Parents do not play on this page - it is their control panel,
      // so the weekend rule never locks them out of it.
      if (isParent) {
        setOpen(true);
        setReason("");
        return;
      }
      if (!isStudent) {
        setOpen(isWeekend());
        setReason(isWeekend() ? "" : "weekday");
        return;
      }
      if (!studentId) {
        setOpen(false);
        setReason("nolink");
        return;
      }
      const modes = await loadPupilGameModes(studentId);
      const ok = pupilGamesOpen(modes);
      setOpen(ok);
      setReason(ok ? "" : modes.includes("blocked") ? "blocked" : "weekday");
    })();
  }, [authLoading, profile?.role, studentId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Personal progress, per device.
  useEffect(() => {
    if (schoolId && profileId) setProgress(loadProgress(schoolId, profileId));
  }, [schoolId, profileId]);

  // The class the leaderboard shows: the pupil's own class, or a
  // parent's first child's class.
  useEffect(() => {
    if (!schoolId || !profile) return;
    (async () => {
      if (isStudent && studentId) {
        const { data } = await supabase.from("students").select("class_id").eq("id", studentId).maybeSingle();
        setClassId((data as { class_id?: string | null } | null)?.class_id ?? null);
        setChildIds([studentId]);
        return;
      }
      if (isParent && parentId) {
        // Approved children across every parent record belonging
        // to this login (migration 0051).
        const ids = await fetchMyApprovedChildIds(parentId);
        setChildIds(ids);
        if (ids[0]) {
          const { data: st } = await supabase.from("students").select("class_id").eq("id", ids[0]).maybeSingle();
          setClassId((st as { class_id?: string | null } | null)?.class_id ?? null);
        }
      }
    })();
  }, [schoolId, profile, isStudent, isParent, studentId, parentId]);

  const startWorld = (world: WorldId) => {
    const make = world === "maths" ? () => makeMathsQuestions(10) : world === "english" ? () => pickEnglish(10) : () => pickAffairs(10);
    setPlaying({ world, isDaily: false, questions: make() });
  };

  const startDaily = () => {
    const daily = makeDailyQuestions();
    setPlaying({ world: daily.subject, isDaily: true, questions: daily.questions });
  };

  // Rounds whose device progress was already counted, so a score
  // save retry never counts the round twice.
  const countedRounds = useRef(new Set<RoundResult>());

  /** Finish a round: count device progress once, then save the
   *  score to game_scores and wait for it - that row is what the
   *  parent Games page and the class leaderboard read. Returns an
   *  error message when the save fails, so the result screen can
   *  offer a retry instead of the score silently going missing. */
  const finishRound = async (result: RoundResult): Promise<string | null> => {
    if (!schoolId || !profileId) return "Not signed in - the score was not saved.";
    if (!countedRounds.current.has(result)) {
      countedRounds.current.add(result);
      setProgress((prev) => {
        const before = prev[result.world];
        const levelBefore = levelFor(before.points);
        const after: SubjectProgress = {
          points: before.points + result.score,
          stars: before.stars + result.stars,
          rounds: before.rounds + 1,
          bestScore: Math.max(before.bestScore, result.score),
          bestStreak: Math.max(before.bestStreak, result.bestStreak),
        };
        const next: Progress = {
          ...prev,
          [result.world]: after,
          dailyDone: result.isDaily ? [...new Set([...prev.dailyDone, todayKey()])] : prev.dailyDone,
        };
        saveProgress(schoolId, profileId, next);
        return next;
      });
    }
    // Pupils only: the round counts on the class leaderboard and
    // on the parent's Games page.
    if (isStudent && studentId && schoolId) {
      const { error } = await supabase.from("game_scores").insert({
        school_id: schoolId,
        student_id: studentId,
        subject: result.world,
        score: result.score,
        correct: result.correct,
        stars: result.stars,
        is_daily: result.isDaily,
      });
      if (error) return error.message;
    }
    return null;
  };

  if (authLoading || open === null) {
    return (
      <div>
        <ConfigBanner />
        <PageHeader
          title="Games"
          sub={
            isParent
              ? "Your children's games - who can play, and how they are doing."
              : "Three game worlds - Maths, English and Current Affairs. Climb levels, earn stars and badges."
          }
        />
        <p className="text-sm text-slate-500">Loading…</p>
      </div>
    );
  }

  if (!open) {
    return (
      <div>
        <ConfigBanner />
        <PageHeader title="Games" sub="Three game worlds - Maths, English and Current Affairs. Climb levels, earn stars and badges." />
        <Card>
          {reason === "role" ? (
            <>
              <h2 className="mb-1 font-semibold">Games are not for this account</h2>
              <p className="text-sm text-slate-600">
                Games are for pupils and parents. Teachers, the school admin
                and the platform owner do not play.
              </p>
            </>
          ) : reason === "plan" ? (
            <>
              <h2 className="mb-1 font-semibold">Games are a Premium feature</h2>
              <p className="text-sm text-slate-600">
                Your school is on the Basic plan, so games are closed for
                now. Ask your school admin about Premium - or about
                switching games on for your school.
              </p>
            </>
          ) : reason === "blocked" ? (
            <>
              <h2 className="mb-1 font-semibold">Games are closed for you right now</h2>
              <p className="text-sm text-slate-600">
                Your parent has blocked games for now. Ask your parent if you
                think this should change.
              </p>
            </>
          ) : reason === "nolink" ? (
            <>
              <h2 className="mb-1 font-semibold">Games are not set up for you yet</h2>
              <p className="text-sm text-slate-600">
                Your login is not linked to a pupil record yet. Ask your school
                admin to link your account, then come back.
              </p>
            </>
          ) : (
            <>
              <h2 className="mb-1 font-semibold">Games open on weekends</h2>
              <p className="text-sm text-slate-600">
                Games open on Saturday and Sunday. Come back at the weekend -
                or ask your parent to allow games for you on weekdays.
              </p>
            </>
          )}
        </Card>
      </div>
    );
  }

  // Parents get the control panel, not the pupil's games page:
  // their children, who can play, and each child's game scores.
  if (isParent) {
    return (
      <ParentGamesPanel
        schoolId={schoolId ?? ""}
        parentId={parentId}
        planClosed={planClosed}
      />
    );
  }

  if (playing) {
    const world = WORLDS.find((w) => w.id === playing.world) ?? WORLDS[0];
    return (
      <div>
        <ConfigBanner />
        <button
          type="button"
          onClick={() => setPlaying(null)}
          className="mb-3 text-sm font-semibold text-royal"
        >
          {"< Back to games"}
        </button>
        <QuizRound
          schoolId={schoolId}
          schoolSlug={schoolSlug}
          title={playing.isDaily ? `Daily Challenge - ${WORLD_LABEL[playing.world]}` : world.label}
          world={playing.world}
          questions={playing.questions}
          isDaily={playing.isDaily}
          onFinish={finishRound}
          onExit={() => setPlaying(null)}
        />
      </div>
    );
  }

  const today = todayKey();
  const dailyDone = progress.dailyDone.includes(today);
  const todayWorld = dailySubject();
  const totalPoints = progress.maths.points + progress.english.points + progress.affairs.points;
  const totalStars = progress.maths.stars + progress.english.stars + progress.affairs.stars;

  return (
    <div>
      <ConfigBanner />
      <PageHeader
        title="Games"
        sub="Three game worlds - answer right, climb levels, earn stars and badges. A round is 10 questions and takes about two minutes."
      />
      <div className="mb-4">
        <GameHost
          schoolId={schoolId}
          schoolSlug={schoolSlug}
          line={
            dailyDone
              ? `Well played today! You have ${totalPoints} points and ${totalStars} stars. Pick a world and play another round.`
              : `Hello! I will ask the questions. You have ${totalPoints} points and ${totalStars} stars - pick a world to play!`
          }
        />
      </div>

      {/* Daily challenge */}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold">Daily Challenge - {WORLD_LABEL[todayWorld]}</h2>
            <p className="text-sm text-slate-500">
              {dailyDone
                ? "Done for today - come back tomorrow for a new one."
                : "One round, the same questions for everyone today. Finish it for 20 bonus points."}
            </p>
          </div>
          <button className={btnCls} onClick={startDaily} disabled={dailyDone}>
            {dailyDone ? "Done today" : "Play today's challenge"}
          </button>
        </div>
      </Card>

      {/* Worlds */}
      <div className="mt-4 grid gap-3 md:grid-cols-3">
        {WORLDS.map((w) => {
          const p = progress[w.id];
          const level = levelFor(p.points);
          return (
            <Card key={w.id}>
              <h2 className="font-semibold">{w.label}</h2>
              <p className="mb-3 text-sm text-slate-500">{w.tagline}</p>
              <p className="text-sm">
                <span className="font-bold text-royal">Level {level}</span>
                {" · "}
                <span className="font-semibold">{badgeFor(level)} badge</span>
              </p>
              <p className="text-sm text-slate-500">
                {p.points} points · {p.stars} stars · {p.rounds} round{p.rounds === 1 ? "" : "s"}
                {p.bestScore > 0 ? ` · Best ${p.bestScore}` : ""}
              </p>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-mist">
                <div
                  className="h-full rounded-full bg-royal"
                  style={{ width: `${Math.min(100, ((p.points % 150) / 150) * 100)}%` }}
                />
              </div>
              <p className="mt-1 text-xs text-slate-500">{pointsToNextLevel(p.points)} points to Level {level + 1}</p>
              <button className={`${btnCls} mt-3 w-full`} onClick={() => startWorld(w.id)}>
                Play
              </button>
            </Card>
          );
        })}
      </div>

      {/* Class leaderboard */}
      {schoolId && classId && (
        <div className="mt-4">
          <Leaderboard schoolId={schoolId} classId={classId} childIds={childIds} />
        </div>
      )}

      <p className="mt-4 text-xs text-slate-400">
        Games are for learning and fun. They do not change your grades.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- round

/** One round: 10 questions, one at a time, four options each. Tap an
 *  option and the correct answer lights up straight away, then the
 *  next question. 3 hearts - a wrong answer costs one, and the round
 *  ends when they run out. A right answer is 10 points, plus a speed
 *  bonus (5 within 5 seconds, 2 within 10). A streak flame grows
 *  with consecutive correct answers. */
function QuizRound({
  schoolId,
  schoolSlug,
  title,
  world,
  questions,
  isDaily,
  onFinish,
  onExit,
}: {
  schoolId: string | null;
  schoolSlug: string;
  title: string;
  world: WorldId;
  questions: QuizQuestion[];
  isDaily: boolean;
  onFinish: (result: RoundResult) => Promise<string | null>;
  onExit: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [hearts, setHearts] = useState(3);
  const [score, setScore] = useState(0);
  const [correct, setCorrect] = useState(0);
  const [streak, setStreak] = useState(0);
  const [bestStreak, setBestStreak] = useState(0);
  const [feedback, setFeedback] = useState("");
  const [done, setDone] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState("");
  const finalResult = useRef<RoundResult | null>(null);
  const questionStart = useRef(Date.now());

  const q = questions[index];

  useEffect(() => {
    questionStart.current = Date.now();
  }, [index]);

  const choose = (i: number) => {
    if (picked !== null || !q) return;
    setPicked(i);
    const elapsed = (Date.now() - questionStart.current) / 1000;
    const right = i === q.answer;
    if (right) {
      const bonus = elapsed <= 5 ? 5 : elapsed <= 10 ? 2 : 0;
      setScore((s) => s + 10 + bonus);
      setCorrect((c) => c + 1);
      const nextStreak = streak + 1;
      setStreak(nextStreak);
      setBestStreak((b) => Math.max(b, nextStreak));
      setFeedback(bonus > 0 ? `Correct - well done! +${10 + bonus} points (fast answer).` : "Correct - well done! +10 points.");
    } else {
      setHearts((h) => h - 1);
      setStreak(0);
      setFeedback(`Not quite - the answer is ${q.options[q.answer]}. You lost a heart.`);
    }
  };

  const saveScore = async (result: RoundResult) => {
    setSaveState("saving");
    const error = await onFinish(result);
    if (error) {
      setSaveError(error);
      setSaveState("error");
    } else {
      setSaveState("saved");
    }
  };

  const finish = () => {
    const answered = index + 1;
    const stars = starsFor(correct);
    const result: RoundResult = {
      world,
      correct,
      answered,
      score: score + (isDaily ? 20 : 0),
      stars,
      bestStreak,
      isDaily,
    };
    finalResult.current = result;
    setDone(true);
    void saveScore(result);
  };

  const next = () => {
    if (hearts <= 0 || index + 1 >= questions.length) {
      finish();
    } else {
      setIndex(index + 1);
      setPicked(null);
      setFeedback("");
    }
  };

  if (done) {
    const stars = starsFor(correct);
    return (
      <Card>
        <GameHost
          schoolId={schoolId}
          schoolSlug={schoolSlug}
          mood={stars >= 2 ? "cheer" : stars === 1 ? "ask" : "sad"}
          line={
            stars === 3
              ? "Three stars - brilliant round! I am proud of you."
              : stars === 2
                ? "Two stars - great work!"
                : stars === 1
                  ? "One star - keep playing to climb."
                  : "No stars this time - play again and beat it. I believe in you!"
          }
        />
        <h2 className="mb-1 mt-4 font-semibold">{hearts <= 0 ? "Out of hearts!" : "Round complete!"}</h2>
        <p className="mb-2 text-3xl font-bold" aria-label={`${stars} of 3 stars`}>
          {"★".repeat(stars)}
          <span className="text-slate-300">{"★".repeat(3 - stars)}</span>
        </p>
        <p className="text-sm text-slate-600">
          {correct} correct out of {index + 1} answered · {score + (isDaily ? 20 : 0)} points
          {isDaily ? " (includes 20 daily bonus)" : ""}
          {bestStreak >= 3 ? ` · Best streak ${bestStreak} in a row` : ""}
        </p>
        <p className="mt-1 text-sm text-slate-600">
          {stars === 3
            ? "Three stars - brilliant round!"
            : stars === 2
              ? "Two stars - great work."
              : stars === 1
                ? "One star - keep playing to climb."
                : "No stars this time - play again and beat it."}
        </p>
        <p className="mt-2 text-xs text-slate-500">
          {saveState === "saving"
            ? "Saving your score…"
            : saveState === "saved"
              ? "Score saved - your parent can see it on their Games page."
              : saveState === "error"
                ? `Your score could not be saved: ${saveError}`
                : ""}
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          {saveState === "error" && finalResult.current && (
            <button className={btnCls} onClick={() => void saveScore(finalResult.current!)}>
              Save my score again
            </button>
          )}
          <button className={btnCls} onClick={onExit}>Back to games</button>
        </div>
      </Card>
    );
  }

  if (!q) {
    return (
      <Card>
        <p className="text-sm text-slate-500">No questions yet.</p>
        <button className={`${btnCls} mt-3`} onClick={onExit}>Back to games</button>
      </Card>
    );
  }

  return (
    <Card>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{title}</h2>
        <p className="text-sm" aria-label={`${hearts} hearts left`}>
          {[0, 1, 2].map((i) => (
            <span key={i} className={i < hearts ? "text-red-500" : "text-slate-300"}>♥ </span>
          ))}
        </p>
      </div>
      <p className="mb-3 text-sm text-slate-500">
        Question {index + 1} of {questions.length} · {score} points
        {streak >= 2 ? (
          <span className="ml-2 font-semibold text-orange-500">🔥 Streak x{streak}</span>
        ) : null}
      </p>
      <GameHost
        schoolId={schoolId}
        schoolSlug={schoolSlug}
        mood={picked === null ? "ask" : picked === q.answer ? "cheer" : "sad"}
        line={picked === null ? HOST_LINES[index % HOST_LINES.length] : feedback}
      />
      <p className="mt-3 font-semibold">{q.question}</p>
      <div className="mt-3 space-y-2">
        {q.options.map((opt, i) => (
          <button
            key={i}
            type="button"
            onClick={() => choose(i)}
            disabled={picked !== null}
            className={`block w-full rounded-lg px-3 py-2 text-left text-sm font-medium ${
              picked === null
                ? "border border-line bg-white hover:bg-mist"
                : i === q.answer
                  ? "border border-green-600 bg-green-50 text-green-800"
                  : i === picked
                    ? "border border-red-400 bg-red-50 text-red-700"
                    : "border border-line bg-white opacity-60"
            }`}
          >
            {opt}
          </button>
        ))}
      </div>
      {picked !== null && (
        <>
          <button className={`${btnCls} mt-3`} onClick={next}>
            {hearts <= 0 || index + 1 >= questions.length ? "See my result" : "Next question"}
          </button>
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- leaderboard

/** The class leaderboard: best round score per pupil in the class,
 *  per subject. Pupils see where they stand; parents see their
 *  child's class. */
function Leaderboard({
  schoolId,
  classId,
  childIds,
}: {
  schoolId: string;
  classId: string;
  childIds: string[];
}) {
  const [subject, setSubject] = useState<WorldId>("maths");
  const [rows, setRows] = useState<{ studentId: string; name: string; score: number; stars: number }[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoaded(false);
      const [{ data: scores }, { data: pupils }] = await Promise.all([
        supabase
          .from("game_scores")
          .select("student_id, score, stars")
          .eq("school_id", schoolId)
          .eq("subject", subject)
          .order("score", { ascending: false })
          .limit(100),
        supabase.from("students").select("id, first_name, last_name").eq("class_id", classId),
      ]);
      if (!alive) return;
      const names = new Map(((pupils as { id: string; first_name: string; last_name: string }[] | null) ?? []).map((p) => [p.id, `${p.first_name} ${p.last_name}`]));
      const best = new Map<string, { score: number; stars: number }>();
      for (const r of (scores as { student_id: string; score: number; stars: number }[] | null) ?? []) {
        if (!names.has(r.student_id)) continue;
        const cur = best.get(r.student_id);
        if (!cur || r.score > cur.score) best.set(r.student_id, { score: r.score, stars: r.stars });
      }
      const list = [...best.entries()]
        .map(([studentId, v]) => ({ studentId, name: names.get(studentId) ?? "", score: v.score, stars: v.stars }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);
      setRows(list);
      setLoaded(true);
    })();
    return () => {
      alive = false;
    };
  }, [schoolId, classId, subject]);

  return (
    <Card>
      <h2 className="mb-1 font-semibold">Class leaderboard</h2>
      <p className="mb-3 text-sm text-slate-500">Best round score in your class - top 5.</p>
      <div className="mb-3 flex flex-wrap gap-2">
        {(Object.keys(WORLD_LABEL) as WorldId[]).map((w) => (
          <button
            key={w}
            onClick={() => setSubject(w)}
            className={`rounded-full px-3 py-1.5 text-sm font-semibold ${subject === w ? "bg-royal text-white" : "border border-line bg-white text-slate-600"}`}
          >
            {WORLD_LABEL[w]}
          </button>
        ))}
      </div>
      {!loaded ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-slate-500">Nobody in your class has played {WORLD_LABEL[subject]} yet - be the first.</p>
      ) : (
        <ol className="space-y-1">
          {rows.map((r, i) => (
            <li
              key={r.studentId}
              className={`flex items-center justify-between rounded-lg px-3 py-2 text-sm ${childIds.includes(r.studentId) ? "bg-royal/10 font-semibold" : "bg-mist"}`}
            >
              <span>
                {i + 1}. {r.name}
                {childIds.includes(r.studentId) ? " (you)" : ""}
              </span>
              <span>
                {r.score} points · {"★".repeat(r.stars)}
                <span className="text-slate-300">{"★".repeat(3 - r.stars)}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- parent panel

type ChildGamesInfo = {
  id: string;
  name: string;
  className: string;
};

type GameScoreRow = {
  student_id: string;
  subject: string;
  score: number;
  correct: number;
  stars: number;
  is_daily: boolean;
  created_at: string;
};

const MODE_CHOICES: { mode: GameMode; label: string }[] = [
  { mode: "always", label: "Any day" },
  { mode: "weekend", label: "Weekends only" },
  { mode: "blocked", label: "Blocked" },
];

/** The parent Games page is a control panel, not the pupil's games
 *  page: every child linked to the parent, a clear Any day /
 *  Weekends only / Blocked choice per child, and that child's game
 *  scores from the server. The weekend rule never locks a parent
 *  out of this page - it is the parent's choice that opens or
 *  closes weekday play, through the same parent_game_settings the
 *  workspace control uses. */
function ParentGamesPanel({
  schoolId,
  parentId,
  planClosed,
}: {
  schoolId: string;
  parentId: string;
  planClosed: boolean;
}) {
  const [children, setChildren] = useState<ChildGamesInfo[]>([]);
  const [myModes, setMyModes] = useState<Record<string, GameMode>>({});
  const [canPlay, setCanPlay] = useState<Record<string, boolean>>({});
  const [scores, setScores] = useState<Record<string, GameScoreRow[]>>({});
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!schoolId || !parentId) return;
    let alive = true;
    (async () => {
      const ids = await fetchMyApprovedChildIds(parentId);
      if (!alive) return;
      if (ids.length === 0) {
        setChildren([]);
        setLoading(false);
        return;
      }
      const [{ data: pupils }, { data: classes }, { data: rows }] = await Promise.all([
        supabase.from("students").select("id, first_name, last_name, class_id").in("id", ids),
        supabase.from("classes").select("id, name").eq("school_id", schoolId),
        supabase
          .from("game_scores")
          .select("student_id, subject, score, correct, stars, is_daily, created_at")
          .in("student_id", ids)
          .order("created_at", { ascending: false })
          .limit(200),
      ]);
      if (!alive) return;
      const classNames = new Map(
        ((classes as { id: string; name: string }[] | null) ?? []).map((c) => [c.id, c.name]),
      );
      const list = (
        (pupils as { id: string; first_name: string; last_name: string; class_id: string | null }[] | null) ?? []
      )
        .map((p) => ({
          id: p.id,
          name: `${p.first_name} ${p.last_name}`,
          className: p.class_id ? classNames.get(p.class_id) ?? "-" : "-",
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      setChildren(list);
      const byStudent = new Map<string, GameScoreRow[]>();
      for (const r of (rows as GameScoreRow[] | null) ?? []) {
        const arr = byStudent.get(r.student_id) ?? [];
        arr.push(r);
        byStudent.set(r.student_id, arr);
      }
      setScores(Object.fromEntries(byStudent));
      // My setting per child, plus whether the child can actually
      // play today - that counts every parent's setting, not just
      // mine: any parent allowing any day wins, else any blocking wins.
      const modes: Record<string, GameMode> = {};
      const open: Record<string, boolean> = {};
      for (const id of ids) {
        modes[id] = await loadGameMode(parentId, id);
        open[id] = pupilGamesOpen(await loadPupilGameModes(id));
      }
      if (!alive) return;
      setMyModes(modes);
      setCanPlay(open);
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [schoolId, parentId]);

  const changeMode = async (studentId: string, next: GameMode) => {
    setSavingId(studentId);
    setError("");
    const err = await saveGameMode(schoolId, parentId, studentId, next);
    if (err) {
      setError(`Could not save: ${err}`);
      setSavingId(null);
      return;
    }
    setMyModes((m) => ({ ...m, [studentId]: next }));
    // Re-read every parent's setting for this child, so the Can play
    // badge counts the other parent's choice too.
    const open = pupilGamesOpen(await loadPupilGameModes(studentId));
    setCanPlay((e) => ({ ...e, [studentId]: open }));
    setSavingId(null);
  };

  return (
    <div>
      <ConfigBanner />
      <PageHeader
        title="Games"
        sub="Choose which of your children can play games, and see how they are doing."
      />
      {planClosed && (
        <div className="mt-4">
          <Card>
            <p className="text-sm text-slate-600">
              Games are switched off for your school right now, so no child
              can play yet. Your choices below are saved and will apply as
              soon as the school switches games on.
            </p>
          </Card>
        </div>
      )}
      {loading ? (
        <p className="mt-4 text-sm text-slate-500">Loading…</p>
      ) : children.length === 0 ? (
        <div className="mt-4">
          <Card>
            <p className="text-sm text-slate-500">
              No children linked to your account yet. Ask the school admin to
              link your children under Parents.
            </p>
          </Card>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          {error && <p className="text-sm font-medium text-red-600">{error}</p>}
          {children.map((child) => (
            <ParentChildGamesCard
              key={child.id}
              child={child}
              mode={myModes[child.id] ?? "weekend"}
              canPlayToday={canPlay[child.id] ?? false}
              rows={scores[child.id] ?? []}
              busy={savingId === child.id}
              onChange={(next) => changeMode(child.id, next)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** One child on the parent control panel: the allow choice, a clear
 *  Can play / Cannot play state, and the child's game scores from
 *  the server (game_scores). Device progress - levels, badges -
 *  lives on the child's device, so it is not shown here; what is
 *  shown is only what the server recorded. */
function ParentChildGamesCard({
  child,
  mode,
  canPlayToday,
  rows,
  busy,
  onChange,
}: {
  child: ChildGamesInfo;
  mode: GameMode;
  canPlayToday: boolean;
  rows: GameScoreRow[];
  busy: boolean;
  onChange: (next: GameMode) => void;
}) {
  const firstName = child.name.split(" ")[0];
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">{child.name}</h2>
          <p className="text-sm text-slate-500">{child.className}</p>
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
            canPlayToday ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"
          }`}
        >
          {canPlayToday ? "Can play" : "Cannot play"}
        </span>
      </div>

      <div className="mt-3">
        <p className={labelCls}>Can {firstName} play games?</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label={`Games for ${child.name}`}>
          {MODE_CHOICES.map((c) => (
            <button
              key={c.mode}
              type="button"
              disabled={busy}
              onClick={() => onChange(c.mode)}
              aria-pressed={mode === c.mode}
              className={`rounded-full px-3 py-1.5 text-sm font-semibold ${
                mode === c.mode ? "bg-royal text-white" : "border border-line bg-white text-slate-600"
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
        <p className="mt-1 text-xs text-slate-500">
          {mode === "always"
            ? `${child.name} can play games any day, including weekdays.`
            : mode === "blocked"
              ? `Games are blocked for ${child.name}, even on weekends.`
              : `Games for ${child.name} follow the school rule - weekends only.`}
        </p>
      </div>

      <h3 className="mb-2 mt-4 text-sm font-semibold">
        Game scores
        {rows.length > 0 && (
          <span className="ml-2 font-normal text-slate-500">
            {rows.length} finished round{rows.length === 1 ? "" : "s"} · last played{" "}
            {new Date(rows[0].created_at).toLocaleDateString()}
          </span>
        )}
      </h3>
      {rows.length === 0 ? (
        <p className="text-sm text-slate-500">
          No finished rounds yet - {firstName}&apos;s scores will appear here as soon as a round is finished.
        </p>
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-3">
            {WORLDS.map((w) => {
              const played = rows.filter((r) => r.subject === w.id);
              const best = played.reduce((m, r) => Math.max(m, r.score), 0);
              const bestStars = played.reduce((m, r) => Math.max(m, r.stars), 0);
              return (
                <p key={w.id} className="rounded-lg bg-mist px-3 py-2 text-sm">
                  <strong>{WORLD_LABEL[w.id]}</strong>
                  <br />
                  {played.length === 0
                    ? "Not played yet"
                    : `Best ${best} points · ${"★".repeat(bestStars)} · ${played.length} round${played.length === 1 ? "" : "s"}`}
                </p>
              );
            })}
          </div>
          <ul className="mt-2 space-y-1 text-sm">
            {rows.slice(0, 5).map((r, i) => (
              <li key={`${r.created_at}-${i}`} className="flex justify-between rounded-lg bg-mist px-3 py-1.5">
                <span>
                  {new Date(r.created_at).toLocaleDateString()} · {WORLD_LABEL[r.subject as WorldId] ?? r.subject}
                  {r.is_daily ? " · Daily challenge" : ""}
                </span>
                <strong>
                  {r.score} points · {r.correct}/10 · {"★".repeat(r.stars)}
                  <span className="text-slate-300">{"★".repeat(3 - r.stars)}</span>
                </strong>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- parent control

/** One child's games setting, shown in the parent workspace. The
 *  parent picks weekends only, any day, or blocked. 'Weekends only'
 *  is the school rule, so it clears the stored setting. */
export function GameAccessControl({
  schoolId,
  parentId,
  studentId,
  studentName,
}: {
  schoolId: string;
  parentId: string;
  studentId: string;
  studentName: string;
}) {
  const [mode, setMode] = useState<GameMode>("weekend");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      const m = await loadGameMode(parentId, studentId);
      if (alive) setMode(m);
    })();
    return () => {
      alive = false;
    };
  }, [parentId, studentId]);

  const change = async (next: GameMode) => {
    setBusy(true);
    setMsg("");
    const err = await saveGameMode(schoolId, parentId, studentId, next);
    setBusy(false);
    if (err) {
      setMsg(`Could not save: ${err}`);
      return;
    }
    // The text under the control is drawn from the saved mode, so it
    // still reads right after a reload - it used to stay on the
    // generic weekend wording whatever was saved.
    setMode(next);
  };

  return (
    <div className="mt-4 rounded-lg bg-mist px-3 py-2 text-sm">
      <label className={labelCls}>Games - {studentName}</label>
      <select
        className={`${inputCls} max-w-xs`}
        value={mode}
        disabled={busy}
        onChange={(e) => change(e.target.value as GameMode)}
        aria-label={`Games setting for ${studentName}`}
      >
        {(Object.keys(GAME_MODE_LABELS) as GameMode[]).map((m) => (
          <option key={m} value={m}>
            {GAME_MODE_LABELS[m]}
          </option>
        ))}
      </select>
      <p className="mt-1 text-xs text-slate-500">
        {mode === "always"
          ? `${studentName} can play games any day.`
          : mode === "blocked"
            ? `Games are blocked for ${studentName}, even on weekends.`
            : `Games for ${studentName} follow the school rule - weekends only.`}
      </p>
      {msg && <p className="mt-1 text-xs font-medium text-red-600">{msg}</p>}
    </div>
  );
}
