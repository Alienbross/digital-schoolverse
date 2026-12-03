// Per-school AI avatar: the small icon users see on the AI
// assistant in their school's portal. Six options live in
// public/ai-avatar/. The platform owner picks one per school on the
// Mother Board; the school admin cannot change it.

export type AiAvatarId = "robot" | "owl" | "spark" | "book" | "bulb" | "pencil";

export const AI_AVATARS: { id: AiAvatarId; label: string; src: string }[] = [
  { id: "robot", label: "Robot", src: "/ai-avatar/ai-robot.webp" },
  { id: "owl", label: "Owl", src: "/ai-avatar/ai-owl.webp" },
  { id: "spark", label: "Spark", src: "/ai-avatar/ai-spark.webp" },
  { id: "book", label: "Book", src: "/ai-avatar/ai-book.webp" },
  { id: "bulb", label: "Bulb", src: "/ai-avatar/ai-bulb.webp" },
  { id: "pencil", label: "Pencil", src: "/ai-avatar/ai-pencil.webp" },
];

export const DEFAULT_AI_AVATAR: AiAvatarId = "robot";

/** Normalise a stored value to a known avatar - unknown, empty or
 *  missing values fall back to the default, never a broken image. */
export function aiAvatarSrc(value: string | null | undefined): string {
  const found = AI_AVATARS.find((a) => a.id === value);
  return found ? found.src : AI_AVATARS[0].src;
}

export function aiAvatarLabel(value: string | null | undefined): string {
  const found = AI_AVATARS.find((a) => a.id === value);
  return found ? found.label : AI_AVATARS[0].label;
}
