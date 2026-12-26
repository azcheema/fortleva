/**
 * What a log line may say about an error: its name and code, never its message.
 * Outside production Prisma puts the caller's own source lines in there, and a
 * query's values travel with some of them.
 */
export const errorTag = (e: unknown): string => {
  if (!(e instanceof Error)) return typeof e;
  const code = (e as { code?: unknown }).code;
  return typeof code === "number" || (typeof code === "string" && /^[\w-]{1,60}$/.test(code)) ? `${e.name} (${code})` : e.name;
};
