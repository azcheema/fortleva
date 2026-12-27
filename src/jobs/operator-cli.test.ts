import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  forTerminal,
  operatorTarget,
  parseOperatorArgs,
  PASSWORD_ARGUMENT_REFUSED,
  pipedLines,
  refuseDatabaseForTests,
  refuseDatabaseOfTheWindow,
} from "./operator-cli";

/** What every one of the operator's scripts has in common. Their own rules are tested beside each. */
const known = { values: ["email", "reason"], switches: ["dry-run"] } as const;

describe("the command line", () => {
  it("reads both spellings of a value, and a switch", () => {
    const parsed = parseOperatorArgs(["--email", "a@b.test", "--reason=a=b", "--dry-run"], known);
    expect(parsed).toEqual({ kind: "run", values: { email: "a@b.test", reason: "a=b" }, switches: new Set(["dry-run"]) });
  });

  it("answers nothing at all with help, unless there is nothing to say", () => {
    expect(parseOperatorArgs([], known)).toEqual({ kind: "help" });
    expect(parseOperatorArgs([], { values: [], switches: [] })).toEqual({ kind: "run", values: {}, switches: new Set() });
    expect(parseOperatorArgs(["-h"], { values: [], switches: [] })).toEqual({ kind: "help" });
  });

  it("refuses a password before anything else, wherever it stands", () => {
    for (const argv of [["--password", "x"], ["--help", "--pw=x"], ["--reason", "--secret"]]) {
      expect(parseOperatorArgs(argv, known)).toEqual({ kind: "error", message: PASSWORD_ARGUMENT_REFUSED });
    }
  });

  it("refuses what it does not know without repeating it, and names what it does", () => {
    const refused = parseOperatorArgs(["--email", "a@b.test", "Tr0ub4dor&3-long"], known);
    expect(refused).toMatchObject({ kind: "error" });
    expect(JSON.stringify(refused)).not.toContain("Tr0ub4dor");
    expect(JSON.stringify(refused)).toContain("--email, --reason, --dry-run, --help");
  });

  it("wants a value once, and a value", () => {
    for (const argv of [["--email"], ["--email", "--dry-run"], ["--email", "a", "--email", "b"], ["--dry-run=no"]]) {
      expect(parseOperatorArgs(argv, known).kind, argv.join(" ")).toBe("error");
    }
  });
});

describe("what others typed, on the operator's terminal", () => {
  const ch = (code: number) => String.fromCodePoint(code);

  it("is one line with an end, and nothing a terminal would obey", () => {
    expect(forTerminal("Åsa Örn-Lindqvist, 李雷")).toBe("Åsa Örn-Lindqvist, 李雷");
    expect(forTerminal(`Anna${ch(10)}  opens the console: yes`)).toBe("Anna?  opens the console: yes");
    // An escape sequence, a line separator, a right-to-left override, a character without a meaning.
    for (const code of [27, 0x9b, 0x2028, 0x202e, 0xe000]) expect(forTerminal(`a${ch(code)}b`), code.toString(16)).toBe("a?b");
    expect(forTerminal("x".repeat(80))).toHaveLength(80);
    expect(forTerminal("x".repeat(81))).toBe(`${"x".repeat(80)}…`);
    // Cut between characters, never through one.
    expect(forTerminal(ch(0x1f511).repeat(81))).toBe(`${ch(0x1f511).repeat(80)}…`);
  });
});

describe("what a pipe brings", () => {
  const LF = String.fromCharCode(10);
  const CR = String.fromCharCode(13);

  it("is its lines, whichever their breaks are, without a byte-order mark and without an empty last one", () => {
    expect(pipedLines(`one${LF}two${LF}`)).toEqual(["one", "two"]);
    expect(pipedLines(`${String.fromCharCode(0xfeff)}one${CR}${LF}two`)).toEqual(["one", "two"]);
    expect(pipedLines("")).toEqual([]);
    // Nothing more is taken away: what looks like too much is for the caller to refuse.
    expect(pipedLines(` one ${LF}${LF}`)).toEqual([" one ", ""]);
  });
});

describe("the database a script is about to work on", () => {
  const url = (host: string, db = "app", user = "app_runtime") => `postgresql://${user}:s3cret-pass@${host}/${db}?sslmode=require`;
  const both = (app: string | undefined, platform: string | undefined) =>
    operatorTarget({ DATABASE_URL: app, PLATFORM_DATABASE_URL: platform });

  it("is said by host and name, never with the credentials that stand beside them", () => {
    const target = both(url("db.example.test:6432"), url("db.example.test:6432", "app", "app_platform"));
    expect(target).toEqual({ ok: true, name: "db.example.test:6432/app" });
  });

  it("Neon's pooled address and its plain one are one database, and so is one that leaves its port unsaid", () => {
    expect(both(url("ep-a-1-pooler.eu.neon.test"), url("ep-a-1.eu.neon.test")).ok).toBe(true);
    expect(both(url("ep-a-1.eu.neon.test"), url("ep-a-1-pooler.eu.neon.test")).ok).toBe(true);
    expect(both(url("db.example.test"), url("db.example.test:5432")).ok).toBe(true);
  });

  const refusalOf = (app: string | undefined, platform: string | undefined): string => {
    const target = both(app, platform);
    if (target.ok) throw new Error(`it took ${target.name}`);
    expect(target.message).not.toContain("s3cret-pass");
    return target.message;
  };

  it("refuses two different ones", () => {
    for (const [app, platform] of [
      [url("ep-a-1.eu.neon.test"), url("ep-b-2.eu.neon.test")],
      [url("db.example.test", "app"), url("db.example.test", "other")],
      [url("db.example.test:5432"), url("db.example.test:6432")],
    ]) {
      expect(refusalOf(app, platform)).toContain("name two different databases");
    }
  });

  it("refuses an owner's address of another database beside them: a trial's and production's in one window", () => {
    const both = { DATABASE_URL: "postgresql://app_runtime:x@ep-live-pooler.neon.tech/neondb", PLATFORM_DATABASE_URL: "postgresql://app_platform:x@ep-live.neon.tech/neondb" };
    expect(operatorTarget({ ...both, DIRECT_URL: "postgresql://neondb_owner:x@ep-live.neon.tech/neondb?sslmode=require" })).toMatchObject({ ok: true });
    for (const DIRECT_URL of ["postgresql://neondb_owner:s3cret@ep-trial.neon.tech/neondb", "'postgresql://neondb_owner:s3cret@ep-live.neon.tech/neondb'"]) {
      const answer = operatorTarget({ ...both, DIRECT_URL });
      expect(answer).toMatchObject({ ok: false, message: expect.stringMatching(/left over from something else.*Open a new window/) });
      expect(JSON.stringify(answer)).not.toContain("s3cret");
    }
  });

  it("NEVER GUESSES ONE THE WINDOW DOES NOT NAME, and says how to name it", () => {
    expect(refusalOf(undefined, undefined)).toMatch(/^this window does not say which database: DATABASE_URL and PLATFORM_DATABASE_URL are not set/);
    expect(refusalOf("", url("a.test"))).toMatch(/: DATABASE_URL is not set/);
    expect(refusalOf(url("a.test"), undefined)).toMatch(/: PLATFORM_DATABASE_URL is not set/);
    expect(refusalOf(undefined, undefined)).toContain("docs/recovery-sheet.html");
  });

  it("says which of the two is no address, the quotes it was pasted with included", () => {
    for (const wrong of ["nonsense", `'${url("a.test")}'`, `"${url("a.test")}"`, "postgresql://u:s3cret-pass@a.test/", "postgresql:///app"]) {
      expect(refusalOf(url("a.test"), wrong), wrong).toMatch(/^PLATFORM_DATABASE_URL is not a database address/);
      expect(refusalOf(wrong, url("a.test")), wrong).toMatch(/^DATABASE_URL is not a database address/);
    }
  });

  it("is the development one or none for a script that makes people up", () => {
    expect(refuseDatabaseOfTheWindow({})).toBeNull();
    expect(refuseDatabaseOfTheWindow({ DATABASE_URL: "", PLATFORM_DATABASE_URL: undefined })).toBeNull();
    for (const env of [{ DATABASE_URL: url("a.test") }, { PLATFORM_DATABASE_URL: url("a.test") }]) {
      const refusal = refuseDatabaseOfTheWindow(env);
      expect(refusal).toContain(Object.keys(env)[0]);
      expect(refusal).not.toContain("s3cret-pass");
    }
  });
});

describe("where the test suites may write", () => {
  const here = "postgres://app_runtime@127.0.0.1:5432/fortleva";
  const away = "postgresql://owner:s3cret-pass@ep-a-b-123.eu-central-1.aws.neon.tech/fortleva";

  it("is a database on this computer, or the one the file names", () => {
    expect(refuseDatabaseForTests({})).toBeNull();
    expect(refuseDatabaseForTests({ DATABASE_URL: here, PLATFORM_DATABASE_URL: here, DIRECT_URL: "postgres://o@[::1]/x" })).toBeNull();
  });

  it("is no other one the window names, the owner's address least of all", () => {
    for (const name of ["DATABASE_URL", "PLATFORM_DATABASE_URL", "DIRECT_URL"]) {
      const refusal = refuseDatabaseForTests({ DATABASE_URL: here, PLATFORM_DATABASE_URL: here, DIRECT_URL: here, [name]: away });
      expect(refusal).toContain(`(${name})`);
      expect(refusal).not.toMatch(/s3cret-pass|neon/);
    }
    expect(refuseDatabaseForTests({ DIRECT_URL: "'not an address'" })).toContain("DIRECT_URL");
  });

  it("is another one only where the run says so", () => {
    expect(refuseDatabaseForTests({ DIRECT_URL: away, TESTS_MAY_WRITE_HERE: "1" })).toBeNull();
    expect(refuseDatabaseForTests({ DIRECT_URL: away, TESTS_MAY_WRITE_HERE: "" })).not.toBeNull();
  });

  it("is asked by everything that tests with a database, before it reads a file", () => {
    for (const file of ["vitest.db.config.ts", "playwright.config.ts", "e2e/fixtures/seed-cli.ts"]) {
      const text = readFileSync(file, "utf8");
      expect(text, file).toMatch(/^loadTestEnv\(\);$/m);
      expect(text, file).not.toMatch(/from "dotenv"/);
    }
    // And there the question comes first, and is not only written down.
    const asks = readFileSync("e2e/fixtures/test-env.ts", "utf8").replace(/^import .*$/gm, "");
    const at = ["refuseDatabaseForTests(process.env)", "throw new Error(refusal)", "loadEnv("].map((step) => asks.indexOf(step));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at).not.toContain(-1);
  });
});
