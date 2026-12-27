/**
 * THE TERMINAL HALF OF THE OPERATOR'S SCRIPTS: what is typed, and what a
 * failure may print. Its rules are `src/jobs/operator-cli.ts`.
 *
 * NOTHING HERE IMPORTS `src/db` AT THE TOP: its client throws at import without
 * a connection string, so each script imports its job dynamically, after
 * `announceTarget` has found one in the window.
 */
import { createInterface } from "node:readline";

import { config as loadEnv } from "dotenv";

import { operatorTarget, refuseDatabaseOfTheWindow, type OperatorTarget } from "../src/jobs/operator-cli";
import { applyKeystrokes } from "../src/jobs/reset-ops-password-policy";

/**
 * `.env.local`, then `.env`, for a script that makes people up: only ever the
 * database they name. THE OPERATOR'S SCRIPTS READ NEITHER (`operatorTarget`). To
 * try one of those on the development database, say so on the command line:
 * `pnpm exec tsx --env-file=.env.local scripts/<name>.ts …`
 */
export function loadDevelopmentEnv(script: string): void {
  const refusal = refuseDatabaseOfTheWindow(process.env);
  if (refusal !== null) {
    console.error(`${script}: ${refusal}`);
    process.exit(1);
  }
  loadEnv({ path: ".env.local", quiet: true });
  loadEnv({ path: ".env", quiet: true });
}

/** Says which database this is about to work on, or why it will not. Read the line it prints. */
export function announceTarget(script: string, note = "", target: OperatorTarget = operatorTarget(process.env)): boolean {
  if (!target.ok) {
    console.error(`${script}: ${target.message}`);
    return false;
  }
  console.error(`database: ${target.name}${note}`);
  // A database nobody has asked for a while may be asleep, and the operator's own
  // line may be slow: five seconds to connect are the app's budget, not theirs.
  process.env["DB_TX_TIMEOUT_MS"] ??= "20000";
  return true;
}

/** One hidden line from the terminal, or null if the operator cancelled (Ctrl+C / Ctrl+D). */
export function promptHidden(question: string): Promise<string | null> {
  const stdin = process.stdin;
  process.stderr.write(question);
  stdin.setEncoding("utf8");
  stdin.setRawMode(true);
  stdin.resume();
  return new Promise((resolve) => {
    let typed = "";
    const onData = (chunk: string) => {
      const next = applyKeystrokes(typed, chunk);
      typed = next.value;
      if (next.outcome === "typing") return;
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write("\n");
      resolve(next.outcome === "entered" ? next.value : null);
    };
    stdin.on("data", onData);
  });
}

/** A new password, hidden and typed twice; null when cancelled, or when the two differ (which it says). */
export async function promptNewPassword(script: string, label: string): Promise<string | null> {
  const firstEntry = await promptHidden(`${label}: `);
  if (firstEntry === null) return null;
  const secondEntry = await promptHidden(`${"The same again".padEnd(label.length)}: `);
  if (secondEntry === null) return null;
  if (firstEntry !== secondEntry) {
    console.error(`${script}: the two entries differ.`);
    return null;
  }
  return firstEntry;
}

/** One visible line from the terminal, or null if the operator cancelled. */
export function promptLine(question: string): Promise<string | null> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    let answer: string | null = null;
    rl.on("SIGINT", () => rl.close());
    rl.on("close", () => resolve(answer));
    rl.question(question, (line) => {
      answer = line;
      rl.close();
    });
  });
}

/**
 * The operator's "yes", after the script has said what it is about to do.
 * Nobody can answer on a pipe, so there `--yes` has to stand on the command
 * line.
 */
export async function goAhead(script: string, alreadyYes: boolean): Promise<boolean> {
  if (alreadyYes) return true;
  if (!process.stdin.isTTY) {
    console.error(`${script}: nobody can answer here (this is not a terminal). Add --yes to go on without asking.`);
    return false;
  }
  const answer = await promptLine("Type yes to go on: ");
  if (answer?.trim().toLowerCase() === "yes") return true;
  console.error(`${script}: stopped — nothing was changed.`);
  return false;
}

/** The whole of a piped stdin. */
export async function readPipedStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Said before a pipe is read, for somebody who meant to type: their terminal hides nothing. */
export const PIPED_NOTICE =
  "reading from stdin (not a terminal). If you meant to TYPE, press Ctrl+C now: this terminal cannot hide input.\n" +
  "Use PowerShell or Windows Terminal; in Git Bash, prefix the command with `winpty`.\n" +
  "A pipe in Windows PowerShell 5.1 turns a letter like ö into a question mark: type there instead.\n";

/**
 * A failure's message with anything hash-shaped removed. A password itself
 * reaches no query (only its scrypt hash does, as hex), but a Prisma error can
 * render a failing call's arguments, and this output is somebody's terminal
 * scrollback.
 */
export function redacted(error: unknown): string {
  const name = error instanceof Error ? error.name : "Error";
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : String(error);
  return `${name}${typeof code === "string" ? ` ${code}` : ""}: ${message.replace(/[0-9a-f]{32,}/gi, "[redacted]")}`;
}

/**
 * Both clients closed, whatever `work` does. A line that breaks or hangs while it
 * is being closed says nothing about the work, which is done by then.
 */
export async function withDatabase<T>(work: () => Promise<T>): Promise<T> {
  const { getPlatformClient, runtimeClient } = await import("../src/db/client");
  try {
    return await work();
  } finally {
    let enough: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled([getPlatformClient().$disconnect(), runtimeClient.$disconnect()]),
      new Promise<void>((resolve) => void (enough = setTimeout(resolve, 3000))),
    ]);
    clearTimeout(enough);
  }
}

/** How a script leaves things that failed on its way, and what to do then. True of all that write in one transaction. */
const ALL_OR_NONE = "Nothing is ever half done here: all of it happened, or none. Run it again with --dry-run to see how things stand.";

/**
 * Runs the script and leaves with its code; a failure is said without anything
 * hash-shaped. Not `process.exit` at once: on Windows the last line printed may
 * still be on its way, and here it can be a link that is shown only this time.
 */
export function runOperatorScript(script: string, main: () => Promise<number>, afterFailure = ALL_OR_NONE): void {
  const leave = (code: number): void => {
    process.exitCode = code;
    setTimeout(() => process.exit(code), 3000).unref();
  };
  main().then(leave, (error: unknown) => {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    console.error(`${script}: failed — ${redacted(error)}`);
    console.error(afterFailure);
    leave(1);
  });
}
