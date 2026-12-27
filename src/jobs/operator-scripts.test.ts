import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/**
 * THE SHAPE OF THE OPERATOR'S SCRIPTS (RUNBOOK §4, §8 and §11). They run on a real
 * deployment, with its database's own password in the window, and take other
 * passwords and keys at the prompt; no test ever runs one there. So what must
 * hold is read off the source: what was typed after the command goes through the
 * parser that refuses a password, the database is named before it is touched,
 * and nothing secret is ever printed. Their jobs have tests of their own.
 */
const SCRIPTS = [
  "after-restore",
  "check-keys",
  "first-accounts",
  "lift-mail-block",
  "make-backup",
  "new-password-link",
  "reset-ops-password",
  "reset-two-factor",
  "restore-backup",
  "set-role-passwords",
] as const;
const PARSERS = [
  "parseOperatorArgs",
  "parseAfterRestoreArgs",
  "parseFirstAccountsArgs",
  "parseMakeBackupArgs",
  "parsePasswordLinkArgs",
  "parseResetOpsArgs",
  "parseResetTwoFactorArgs",
  "parseRestoreBackupArgs",
  "parseRolePasswordsArgs",
];
/** What is hidden everywhere else and has to be shown, once: a key and two addresses nobody has seen yet. */
const SHOWN: Partial<Record<(typeof SCRIPTS)[number], string>> = {
  "make-backup": "console.log(made.secret)",
  "set-role-passwords": "console.log(`\\nDATABASE_URL\\n${newAddresses[0]}\\n\\nPLATFORM_DATABASE_URL\\n${newAddresses[1]}\\n`)",
};
/** A backup that is only tried, or only its files brought back, touches no database: then none is asked for. */
const ANNOUNCED = /if \((?:database && )?!announceTarget\(/;

const textOf = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const nodesOf = (rel: string): ts.Node[] => {
  const out: ts.Node[] = [];
  const visit = (node: ts.Node) => {
    out.push(node);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(rel, textOf(rel), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS));
  return out;
};
const identifiersIn = (node: ts.Node): string[] => {
  const found: string[] = ts.isIdentifier(node) ? [node.text] : [];
  ts.forEachChild(node, (child) => void found.push(...identifiersIn(child)));
  return found;
};
const SECRET = /password|passwords|entry|typed|hash|secret|encryptionKey|saved|both|stdin|addresses/i;

describe("the operator's scripts", () => {
  it("are these: every script that announces the database it will work on", () => {
    const announcing = readdirSync(join(process.cwd(), "scripts"))
      .filter((f) => f.endsWith(".ts") && f !== "operator-terminal.ts" && textOf(`scripts/${f}`).includes("announceTarget("))
      .map((f) => f.replace(/\.ts$/, ""));
    expect(announcing.sort()).toEqual([...SCRIPTS]);
  });

  describe.each(SCRIPTS)("%s", (script) => {
    const rel = `scripts/${script}.ts`;
    const text = textOf(rel);
    const nodes = nodesOf(rel);
    const calls = nodes.filter(ts.isCallExpression);

    it("reads what was typed after it once, through the parser that refuses a password", () => {
      const reads = nodes.filter((n) => ts.isPropertyAccessExpression(n) && n.getText() === "process.argv");
      expect(reads).toHaveLength(1);
      const parsing = calls.filter((c) => c.arguments[0]?.getText() === "process.argv.slice(2)");
      expect(parsing.map((c) => c.expression.getText())).toHaveLength(1);
      expect(PARSERS).toContain(parsing[0]!.expression.getText());
    });

    it("says which database it will work on before it loads anything that can reach one", () => {
      const imports = nodes.filter(ts.isImportDeclaration).map((d) => (d.moduleSpecifier as ts.StringLiteral).text);
      for (const specifier of imports) {
        expect(specifier, `${rel} imports ${specifier} at the top`).toMatch(
          /^(?:\.\/operator-terminal|\.\.\/src\/jobs\/(?:operator-cli|[a-z-]+-policy))$/,
        );
      }
      const dynamic = calls.filter((c) => c.expression.kind === ts.SyntaxKind.ImportKeyword);
      expect(dynamic.length).toBeGreaterThan(0);
      const announced = text.search(ANNOUNCED);
      expect(announced).toBeGreaterThan(-1);
      for (const loads of dynamic) expect(loads.getStart(), loads.getText()).toBeGreaterThan(announced);
    });

    it("prints nothing that was typed at a prompt", () => {
      const outputs = calls.filter(
        (c) =>
          ts.isPropertyAccessExpression(c.expression) &&
          (c.expression.expression.getText() === "console" || c.expression.name.text === "write"),
      );
      expect(outputs.length).toBeGreaterThan(2);
      const secret = outputs.filter((call) => call.arguments.flatMap(identifiersIn).some((id) => SECRET.test(id)));
      expect(secret.map((call) => call.getText())).toEqual(SHOWN[script] === undefined ? [] : [SHOWN[script]]);
    });

    it("reads its database out of the window and out of no file", () => {
      expect(text).not.toMatch(/dotenv|loadDevelopmentEnv|(?<!process)\.env/);
    });

    it("tells an agent to keep away", () => {
      expect(text).toContain("AGENTS NEVER RUN THIS AGAINST A REAL DATABASE");
    });
  });

  it("the terminal they share opens a settings file for the development scripts alone", () => {
    const loads = nodesOf("scripts/operator-terminal.ts")
      .filter(ts.isCallExpression)
      .filter((c) => c.expression.getText() === "loadEnv");
    expect(loads.length).toBeGreaterThan(0);
    for (const load of loads) {
      let up: ts.Node = load;
      while (!ts.isFunctionDeclaration(up)) up = up.parent;
      expect(up.name?.text).toBe("loadDevelopmentEnv");
    }
  });

  it("the terminal they share prints nothing that was typed either", () => {
    const outputs = nodesOf("scripts/operator-terminal.ts")
      .filter(ts.isCallExpression)
      .filter((c) => ts.isPropertyAccessExpression(c.expression) && /^(?:console|process\.std(?:err|out))$/.test(c.expression.expression.getText()));
    expect(outputs.length).toBeGreaterThan(5);
    for (const call of outputs) {
      expect(call.arguments.flatMap(identifiersIn).filter((id) => SECRET.test(id) || id === "answer"), call.getText()).toEqual([]);
    }
  });

  it("are written down as they are: every script the recovery sheet or the runbook names, and every option it gives", () => {
    const found = ["docs/recovery-sheet.html", "docs/RUNBOOK.md"].flatMap((paper) =>
      [...textOf(paper).replace(/<\/?(?:span|code)>/g, "").matchAll(/scripts\/([a-z-]+)\.ts([^`\n]*)/g)].map((m) => ({
        paper,
        script: m[1]!,
        options: m[2]!.match(/--[a-z-]+/g) ?? [],
      })),
    );
    const there = readdirSync(join(process.cwd(), "scripts"));
    for (const { paper, script, options } of found) {
      expect(there, paper).toContain(`${script}.ts`);
      const text = textOf(`scripts/${script}.ts`);
      for (const option of options) expect(text, `${paper}: ${script} ${option}`).toMatch(new RegExp(`^  ${option}(?: |$)`, "m"));
    }
    const onTheSheet = found.filter((f) => f.paper === "docs/recovery-sheet.html").map((f) => f.script);
    expect(onTheSheet.sort()).toEqual(["check-keys", "new-password-link", "reset-ops-password", "reset-two-factor"]);
  });

  it("the recovery sheet calls the app's own buttons by their names", () => {
    const sheet = textOf("docs/recovery-sheet.html");
    const pressed = [...sheet.matchAll(/<b>([^<]+)<\/b>/g)].map((m) => m[1]);
    const names = [
      en.auth.login.useBackup,
      en.auth.login.forgot,
      en.account.title,
      en.account.replace.open,
      en.account.password.submit,
      en.account.backupCodes.reissue,
      en.clients.showArchived,
      en.projects.showArchived,
      en.projects.backlog.binLink,
    ];
    expect(new Set(pressed.filter((name) => name !== "Instant Rollback"))).toEqual(new Set(names));
    // Before anybody has signed in, the page speaks the browser's language.
    for (const name of [sv.auth.login.useBackup, sv.auth.login.forgot]) expect(sheet).toContain(name);
  });

  it("the two that make people up know only the development database", () => {
    for (const script of ["create-test-member", "seed-naxdor"]) {
      const text = textOf(`scripts/${script}.ts`);
      const loaded = text.indexOf(`loadDevelopmentEnv("${script}");`);
      expect(loaded, script).toBeGreaterThan(-1);
      expect(text.indexOf('import("../src/db/client")'), script).toBeGreaterThan(loaded);
      expect(text, script).not.toMatch(/from "dotenv"|announceTarget/);
    }
  });

  it("after-restore asks whether the tables are this program's before it reads or ends anything", () => {
    const text = textOf("scripts/after-restore.ts");
    // …and stops when they are not.
    const compared = text.search(/const (\w+) = refuseOtherVersion\(await compareChanges\(\)\);\s+if \(\1 !== null\) \{\n[^\n]+\n\s+return 1;\n\s+\}/);
    expect(compared).toBeGreaterThan(-1);
    expect(text.indexOf("await afterRestore(")).toBeGreaterThan(compared);
    expect(text.indexOf("dryRun: false")).toBeGreaterThan(text.indexOf("await goAhead("));
  });

  it("restore-backup knows its storage before the yes, and says what comes next even when files are missing", () => {
    const text = textOf("scripts/restore-backup.ts");
    const order = ["getStorage()", "await goAhead(", "notBack = filesNotBack(outcome);", "of database ? AFTER_BRINGING_BACK", "return notBack === null ? 0 : refused(notBack);"];
    const places = order.map((what) => {
      expect(text.split(what), what).toHaveLength(2);
      return text.indexOf(what);
    });
    expect(places).toEqual([...places].sort((x, y) => x - y));
  });

  it("the three that have a door for their own database test do not open it", () => {
    expect(textOf("scripts/first-accounts.ts")).not.toContain("besideOthers");
    expect(textOf("scripts/after-restore.ts").match(/scope: [^,]+/g)).toEqual(['scope: "everybody"', 'scope: "everybody"']);
    const tried = nodesOf("scripts/check-keys.ts").filter(ts.isCallExpression).filter((c) => c.expression.getText() === "checkKeys");
    expect(tried.map((c) => c.arguments.length)).toEqual([1]);
  });
});
