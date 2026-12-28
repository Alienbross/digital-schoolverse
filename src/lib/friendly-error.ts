// Turn raw database errors into plain words for the screen.
// Postgres unique-violation (23505) is the common one: a class,
// branch or subject name that already exists, or a parent already
// linked to a child. The raw message ("duplicate key value violates
// unique constraint ...") never reaches the user.
//
// Usage:
//   friendlyError(error, {
//     duplicate: "A class with that name already exists.",
//     fallback: "Could not add the class. Please try again.",
//   })
// A plain string second argument is treated as the fallback.

export type FriendlyErrorOptions = {
  /** Shown when the error is a duplicate (Postgres 23505). */
  duplicate?: string;
  /** Shown for any other error, instead of the raw message. */
  fallback?: string;
};

type ErrorLike = { code?: unknown; message?: unknown };

function isDuplicate(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as ErrorLike;
  if (e.code === "23505") return true;
  const message = typeof e.message === "string" ? e.message.toLowerCase() : "";
  return (
    message.includes("duplicate key") ||
    message.includes("unique constraint") ||
    message.includes("already exists")
  );
}

export function friendlyError(
  error: unknown,
  options?: FriendlyErrorOptions | string,
): string {
  const opts: FriendlyErrorOptions =
    typeof options === "string" ? { fallback: options } : (options ?? {});
  if (isDuplicate(error)) {
    return opts.duplicate ?? "That already exists - check the list and try a different name.";
  }
  if (opts.fallback) return opts.fallback;
  if (error && typeof error === "object") {
    const message = (error as ErrorLike).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  if (typeof error === "string" && error.trim()) return error;
  return "Something went wrong. Please try again.";
}
