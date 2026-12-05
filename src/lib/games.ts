import { supabase } from "@/lib/supabase";

/** Parent control for one child's games. 'weekend' is the school
 *  rule (Saturday and Sunday only). 'always' opens games on
 *  weekdays too. 'blocked' closes them even on weekends. No row
 *  means the school rule applies. */
export type GameMode = "weekend" | "always" | "blocked";

export const GAME_MODE_LABELS: Record<GameMode, string> = {
  weekend: "Weekends only (school rule)",
  always: "Allowed any day",
  blocked: "Blocked",
};

/** Games open on Saturday and Sunday by default. Local time. */
export function isWeekend(date: Date = new Date()): boolean {
  const day = date.getDay();
  return day === 0 || day === 6;
}

/** Effective access for one pupil, from every parent setting on
 *  that pupil. Any parent allowing any day wins; otherwise any
 *  parent blocking wins; otherwise the weekend rule applies. */
export function pupilGamesOpen(
  modes: GameMode[],
  date: Date = new Date(),
): boolean {
  if (modes.includes("always")) return true;
  if (modes.includes("blocked")) return false;
  return isWeekend(date);
}

/** Plan gate for games (migration 0032): games are a premium
 *  feature, so they open only when the school is on Premium or
 *  Diamond, or when games are switched on singly for the school.
 *  The parent setting is a second gate on top of this one. */
export function schoolGamesOpen(
  plan: string | null | undefined,
  featureGames?: boolean | null,
): boolean {
  return plan === "Premium" || plan === "Diamond" || featureGames === true;
}

export async function loadPupilGameModes(
  studentId: string,
): Promise<GameMode[]> {
  const { data } = await supabase
    .from("parent_game_settings")
    .select("mode")
    .eq("student_id", studentId);
  return ((data as { mode: string }[] | null) ?? [])
    .map((r) => r.mode)
    .filter((m): m is GameMode => m === "weekend" || m === "always" || m === "blocked");
}

export async function loadGameMode(
  parentId: string,
  studentId: string,
): Promise<GameMode> {
  const { data } = await supabase
    .from("parent_game_settings")
    .select("mode")
    .eq("parent_id", parentId)
    .eq("student_id", studentId)
    .maybeSingle();
  const mode = (data as { mode: string } | null)?.mode;
  return mode === "always" || mode === "blocked" ? mode : "weekend";
}

/** Save one parent's setting for one child. 'weekend' is the
 *  school rule, so it deletes the row instead of storing it. */
export async function saveGameMode(
  schoolId: string,
  parentId: string,
  studentId: string,
  mode: GameMode,
): Promise<string | null> {
  if (mode === "weekend") {
    const { error } = await supabase
      .from("parent_game_settings")
      .delete()
      .eq("parent_id", parentId)
      .eq("student_id", studentId);
    return error ? error.message : null;
  }
  const { error } = await supabase.from("parent_game_settings").upsert(
    {
      school_id: schoolId,
      parent_id: parentId,
      student_id: studentId,
      mode,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "parent_id,student_id" },
  );
  return error ? error.message : null;
}

// ---------------------------------------------------------------- quizzes
//
// Every game is a quiz: one question with four options, the correct
// answer shown straight after picking, then the next question. Three
// quizzes - Maths, English and Current Affairs - for pupils and
// parents. Teachers do not play.

/** One quiz question: the text, four options, and the index of the
 *  correct option. */
export type QuizQuestion = {
  question: string;
  options: string[];
  answer: number;
};

/** Back-compat alias - the affairs bank was typed this way before. */
export type AffairsQuestion = QuizQuestion;

function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** Four options around a correct number: the answer plus three
 *  close wrong numbers, shuffled, all different. */
function numberOptions(answer: number): { options: string[]; answer: number } {
  const wrong = new Set<number>();
  for (const d of shuffle([1, -1, 2, -2, 10, -10, 5, -5, 11, -11])) {
    if (wrong.size >= 3) break;
    const v = answer + d;
    if (v >= 0 && v !== answer) wrong.add(v);
  }
  const options = shuffle([answer, ...wrong]);
  return { options: options.map(String), answer: options.indexOf(answer) };
}

/** 10 mental-maths questions at primary level: addition and
 *  subtraction up to 100, multiplication up to 12 times 12. Each
 *  one is a question with four options to pick from. */
export function makeMathsQuestions(count = 10): QuizQuestion[] {
  const out: QuizQuestion[] = [];
  for (let i = 0; i < count; i++) {
    const kind = i % 3;
    let text: string;
    let answer: number;
    if (kind === 0) {
      const a = randInt(11, 99);
      const b = randInt(11, 99);
      text = `${a} + ${b} = ?`;
      answer = a + b;
    } else if (kind === 1) {
      const a = randInt(21, 100);
      const b = randInt(11, a);
      text = `${a} - ${b} = ?`;
      answer = a - b;
    } else {
      const a = randInt(2, 12);
      const b = randInt(2, 12);
      text = `${a} x ${b} = ?`;
      answer = a * b;
    }
    const opts = numberOptions(answer);
    out.push({ question: text, options: opts.options, answer: opts.answer });
  }
  return out;
}

// ---------------------------------------------------------------- english

/** English question bank - grammar, vocabulary, spelling and
 *  meaning, at primary and junior secondary level. */
export const ENGLISH_BANK: QuizQuestion[] = [
  {
    question: "She ___ to school every day.",
    options: ["go", "goes", "going", "gone"],
    answer: 1,
  },
  {
    question: "Which word is a noun?",
    options: ["Quickly", "Happiness", "Run", "Beautiful"],
    answer: 1,
  },
  {
    question: "What is the opposite of brave?",
    options: ["Strong", "Cowardly", "Happy", "Kind"],
    answer: 1,
  },
  {
    question: "What is the plural of child?",
    options: ["Childs", "Childes", "Children", "Childrens"],
    answer: 2,
  },
  {
    question: "Which word is spelled correctly?",
    options: ["Neccessary", "Necessary", "Necesary", "Neccesary"],
    answer: 1,
  },
  {
    question: "The cat is ___ the table.",
    options: ["under", "in", "at", "of"],
    answer: 0,
  },
  {
    question: "What is the past tense of go?",
    options: ["Goed", "Went", "Gone", "Going"],
    answer: 1,
  },
  {
    question: "Which word is a verb?",
    options: ["Dog", "Jump", "Blue", "Sweet"],
    answer: 1,
  },
  {
    question: "___ is my best friend.",
    options: ["He", "Him", "His", "Them"],
    answer: 0,
  },
  {
    question: "Which sentence is punctuated correctly?",
    options: ["what is your name", "What is your name?", "what is your Name?", "What is your name"],
    answer: 1,
  },
  {
    question: "Which word means the same as happy?",
    options: ["Sad", "Angry", "Joyful", "Tired"],
    answer: 2,
  },
  {
    question: "A person who writes books is called a ...",
    options: ["Teacher", "Author", "Doctor", "Farmer"],
    answer: 1,
  },
  {
    question: "Which word is an adjective?",
    options: ["Quickly", "Tall", "Run", "Yesterday"],
    answer: 1,
  },
  {
    question: "Neither the teacher nor the pupils ___ in class.",
    options: ["was", "were", "is", "are"],
    answer: 1,
  },
  {
    question: "What is the opposite of early?",
    options: ["Soon", "Late", "Quick", "First"],
    answer: 1,
  },
  {
    question: "___ honest man came to see you.",
    options: ["A", "An", "The", "Some"],
    answer: 1,
  },
  {
    question: "She has ___ apples than her brother.",
    options: ["many", "more", "much", "most"],
    answer: 1,
  },
  {
    question: "Which word is spelled correctly?",
    options: ["Enviroment", "Environment", "Envirnment", "Enviornment"],
    answer: 1,
  },
];

export function pickEnglish(count = 10): QuizQuestion[] {
  return shuffle(ENGLISH_BANK).slice(0, count);
}

// ---------------------------------------------------------------- current affairs

/** Starter question bank - Nigerian and world general knowledge.
 *  The school can update this set later; it is not a live feed. */
export const AFFAIRS_BANK: QuizQuestion[] = [
  {
    question: "What is the capital of Nigeria?",
    options: ["Lagos", "Abuja", "Kano", "Ibadan"],
    answer: 1,
  },
  {
    question: "Which river is the longest in Nigeria?",
    options: ["River Benue", "River Niger", "River Kaduna", "River Cross"],
    answer: 1,
  },
  {
    question: "How many states are in Nigeria?",
    options: ["30", "36", "37", "42"],
    answer: 1,
  },
  {
    question: "What colours are on the Nigerian flag?",
    options: ["Red, white and blue", "Green, white and green", "Green and yellow", "Blue and white"],
    answer: 1,
  },
  {
    question: "Which Nigerian city is known as the Centre of Excellence?",
    options: ["Abuja", "Kano", "Lagos", "Enugu"],
    answer: 2,
  },
  {
    question: "What is the currency of Nigeria?",
    options: ["Cedi", "Naira", "Rand", "Shilling"],
    answer: 1,
  },
  {
    question: "Which ocean is on the coast of Lagos?",
    options: ["Indian Ocean", "Pacific Ocean", "Atlantic Ocean", "Arctic Ocean"],
    answer: 2,
  },
  {
    question: "What is the capital of Ghana?",
    options: ["Accra", "Kumasi", "Abuja", "Lome"],
    answer: 0,
  },
  {
    question: "Which planet is known as the Red Planet?",
    options: ["Venus", "Jupiter", "Saturn", "Mars"],
    answer: 3,
  },
  {
    question: "How many days are in a leap year?",
    options: ["364", "365", "366", "367"],
    answer: 2,
  },
  {
    question: "What is the largest continent in the world?",
    options: ["Africa", "Europe", "Asia", "North America"],
    answer: 2,
  },
  {
    question: "Which gas do plants take in from the air?",
    options: ["Oxygen", "Carbon dioxide", "Nitrogen", "Hydrogen"],
    answer: 1,
  },
  {
    question: "What is the capital of the United Kingdom?",
    options: ["Paris", "London", "Dublin", "Madrid"],
    answer: 1,
  },
  {
    question: "Which instrument tells us the temperature?",
    options: ["Barometer", "Thermometer", "Compass", "Scale"],
    answer: 1,
  },
  {
    question: "What is the first month of the school year in Nigeria?",
    options: ["January", "September", "May", "March"],
    answer: 1,
  },
];

export function pickAffairs(count = 10): QuizQuestion[] {
  return shuffle(AFFAIRS_BANK).slice(0, count);
}

// ---------------------------------------------------------------- daily challenge

/** The daily challenge subject rotates by day, so everyone in the
 *  school gets the same challenge on the same day. */
export const DAILY_SUBJECTS = ["maths", "english", "affairs"] as const;
export type DailySubject = (typeof DAILY_SUBJECTS)[number];

export function dailySubject(date: Date = new Date()): DailySubject {
  const start = new Date(date.getFullYear(), 0, 0);
  const dayOfYear = Math.floor((date.getTime() - start.getTime()) / 86400000);
  return DAILY_SUBJECTS[dayOfYear % DAILY_SUBJECTS.length];
}

/** Small seeded shuffle - the same date always gives the same
 *  questions, so the daily challenge is fair for the whole class. */
export function seededShuffle<T>(items: T[], seedText: string): T[] {
  let seed = 0;
  for (let i = 0; i < seedText.length; i++) {
    seed = (seed * 31 + seedText.charCodeAt(i)) >>> 0;
  }
  const rand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** Today's date as YYYY-MM-DD, local time - the daily challenge key. */
export function todayKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** The daily challenge round: 10 questions on today's subject,
 *  the same set for everyone that day. */
export function makeDailyQuestions(date: Date = new Date()): { subject: DailySubject; questions: QuizQuestion[] } {
  const subject = dailySubject(date);
  const key = todayKey(date);
  if (subject === "maths") {
    // Seeded maths: same sums for everyone, different every day.
    const rand = (() => {
      let seed = 0;
      for (let i = 0; i < key.length; i++) seed = (seed * 31 + key.charCodeAt(i)) >>> 0;
      return () => {
        seed = (seed + 0x6d2b79f5) >>> 0;
        let t = seed;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    })();
    const rInt = (min: number, max: number) => Math.floor(rand() * (max - min + 1)) + min;
    const questions: QuizQuestion[] = [];
    for (let i = 0; i < 10; i++) {
      const kind = i % 3;
      let text: string;
      let answer: number;
      if (kind === 0) {
        const a = rInt(11, 99);
        const b = rInt(11, 99);
        text = `${a} + ${b} = ?`;
        answer = a + b;
      } else if (kind === 1) {
        const a = rInt(21, 100);
        const b = rInt(11, a);
        text = `${a} - ${b} = ?`;
        answer = a - b;
      } else {
        const a = rInt(2, 12);
        const b = rInt(2, 12);
        text = `${a} x ${b} = ?`;
        answer = a * b;
      }
      const opts = numberOptions(answer);
      questions.push({ question: text, options: opts.options, answer: opts.answer });
    }
    return { subject, questions };
  }
  const bank = subject === "english" ? ENGLISH_BANK : AFFAIRS_BANK;
  return { subject, questions: seededShuffle(bank, key).slice(0, 10) };
}
