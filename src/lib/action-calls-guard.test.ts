import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * EVERY SERVER ACTION CALLED FROM THE BROWSER HAS SOMEBODY WAITING FOR A "NO".
 *
 * An action's promise REJECTS when nobody answers it — a dropped connection, a
 * session that ended, a page older than the last deploy (`action-failure.ts`).
 * Uncaught inside a transition or a `useActionState` it replaces the page with
 * the error screen, and what was typed on it goes with it; uncaught in a plain
 * handler it is said to nobody and a button stays pressed. On 2026-12-24 some
 * 180 calls were of the first two kinds.
 *
 * THE RULES, over every binding a `"use client"` file imports from a
 * `"use server"` module:
 *   1. a call is made in the function handed to a runner, or in a `try` with a
 *      `catch`, or has a `.catch(…)` on its chain. The way up stops at any
 *      other function: a `try` around `start(async () => …)` catches nothing
 *      that happens inside it. A runner is one of `RUNNERS`, or a function of
 *      the file's own that answers for the function it is handed (`ownRunners`);
 *   2. handed on as a value, it goes to `useFormAction(…)`, to a component's
 *      prop, or into a row menu's item as its `formAction`, which `<RowActions>`
 *      runs through `useReach` — never to `useActionState(…)`, which has no
 *      answer for a call nobody answered;
 *   3. the component it is handed to calls it as rule 1 says: a prop whose type
 *      is `(…) => Promise<…>` counts as an action, unless `HANDED_ANSWERED`
 *      says who answers for it.
 *
 * And a raw `<form action={…}>`: React empties one after every action, and an
 * unanswered one puts the error screen up. In a client file the lint rule
 * refuses it (`eslint.config.mjs`); in a page the server draws, `RAW_FORMS`
 * lists the few there are, and none has anything to fill in.
 *
 * A TRIPWIRE, NOT A PROOF: it knows a runner, and a prop, by its NAME.
 */
const RUNNERS: ReadonlySet<string> = new Set([
  "reach", // useReach
  "run", // useRun: reach + a toast + the refresh
  "useFormAction", // handed a function of the form's own, which calls the action
  "commit", // usePanelCommit: reach + a toast with the answer's own words
]);

/** Rule 3's exceptions: what is handed in answers for itself. */
const HANDED_ANSWERED: ReadonlySet<string> = new Set([
  "components/rich-text/comment-editor.tsx onSubmit", // resolves "did it land": both callers `reach` inside it
  "components/rich-text/description-editor.tsx save", // `reach` is in description-field.tsx
]);

/** Forms with nothing to fill in, on pages the server draws. */
const RAW_FORMS = [
  "app/(tenant)/(authed)/dashboard/page.tsx", // open another workspace
  "app/(tenant)/invite/[token]/page.tsx", // accept
  "app/(tenant)/view-as/view-as-banner.tsx", // leave the client's view
];

/** `"use client"`, `"use server"` or nothing, from a file's first token: parsing all of them takes half a minute. */
const directiveOf = (source: string): string | null => {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.JSX, source);
  return scanner.scan() === ts.SyntaxKind.StringLiteral ? scanner.getTokenValue() : null;
};

const nameOf = (callee: ts.Expression): string | null =>
  ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;

/** Rule 1: is anybody waiting for this call to fail? */
function answered(call: ts.CallExpression, runners: ReadonlySet<string>): boolean {
  let node: ts.Node = call;
  for (;;) {
    const parent = node.parent;
    if (!parent) return false;
    if (ts.isTryStatement(parent) && parent.tryBlock === node && parent.catchClause) return true;
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === node &&
      parent.name.text === "catch" &&
      ts.isCallExpression(parent.parent) &&
      parent.parent.expression === parent
    ) {
      return true;
    }
    if (ts.isFunctionLike(node)) {
      if (!ts.isCallExpression(parent) || !parent.arguments.some((a) => a === node)) return false;
      const host = nameOf(parent.expression);
      if (host !== null && runners.has(host)) return true;
      // `.then((r) => second(r)).catch(…)`: the chain waits for both.
      if (host !== "then") return false;
    }
    node = parent;
  }
}

/**
 * `RUNNERS`, and the file's own: `const edit = (row, fn) => run(async () => …
 * await fn() …)`. One of those is a runner when EVERY use it makes of a
 * parameter is a call that rule 1 passes, or hands it on to a runner — looked
 * for again until no more turn up, since one may stand on another. Whatever it
 * is called: a file's own `run` is judged, not believed. And a hook's runner
 * keeps being one under another name (`const { run: save } = useRun()`).
 */
function ownRunners(file: ts.SourceFile): ReadonlySet<string> {
  const known = new Set(RUNNERS);
  const named: { name: string; fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration }[] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name) named.push({ name: node.name.text, fn: node });
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const { name, initializer: from } = node;
      if (ts.isIdentifier(name) && (ts.isArrowFunction(from) || ts.isFunctionExpression(from))) named.push({ name: name.text, fn: from });
      const hook = ts.isCallExpression(from) ? nameOf(from.expression) : null;
      if (ts.isIdentifier(name) && hook === "useReach") known.add(name.text);
      if (ts.isObjectBindingPattern(name) && (hook === "useRun" || hook === "usePanelCommit")) {
        for (const { name: given, propertyName = given } of name.elements) {
          if (ts.isIdentifier(given) && ts.isIdentifier(propertyName) && RUNNERS.has(propertyName.text)) known.add(given.text);
        }
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(file);
  for (const { name } of named) known.delete(name);
  const answersFor = (body: ts.Node, parameter: string): boolean => {
    let uses = 0;
    let all = true;
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && node.text === parameter && ts.isCallExpression(node.parent)) {
        const call = node.parent;
        uses += 1;
        if (call.expression === node) all &&= answered(call, known);
        else all &&= known.has(nameOf(call.expression) ?? "");
      }
      ts.forEachChild(node, visit);
    };
    visit(body);
    return uses > 0 && all;
  };
  for (let before = -1; before !== known.size; ) {
    before = known.size;
    for (const { name, fn } of named) {
      if (fn.body && fn.parameters.some((p) => ts.isIdentifier(p.name) && answersFor(fn.body!, p.name.text))) known.add(name);
    }
  }
  return known;
}

/** The names of the props a file declares as `(…) => Promise<…>`: somebody's action, handed in. */
function handedIn(file: ts.SourceFile): ReadonlySet<string> {
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertySignature(node) &&
      ts.isIdentifier(node.name) &&
      node.type &&
      ts.isFunctionTypeNode(node.type) &&
      ts.isTypeReferenceNode(node.type.type) &&
      node.type.type.typeName.getText(file) === "Promise"
    ) {
      found.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Every use of an action that breaks a rule in one client file, as `file:line name (rule n)`. */
function unansweredIn(source: string, fileName: string, isAction: (specifier: string) => boolean): string[] {
  const imports = [...source.matchAll(/\bfrom\s*["']([^"']+)["']/g)].some((m) => isAction(m[1]!));
  if (!imports && !source.includes("=> Promise<")) return [];
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const actions = new Set<string>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly || !isAction(statement.moduleSpecifier.text)) continue;
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const e of clause.namedBindings.elements) if (!e.isTypeOnly) actions.add(e.name.text);
    }
  }
  const runners = ownRunners(file);
  const props = handedIn(file);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node) && actions.has(node.text)) {
      const parent = node.parent;
      let rule: number | null = null;
      if (ts.isCallExpression(parent) && parent.expression === node) rule = answered(parent, runners) ? null : 1;
      else if (ts.isCallExpression(parent)) rule = nameOf(parent.expression) === "useFormAction" ? null : 2;
      else if (ts.isPropertyAssignment(parent) && parent.initializer === node && parent.name.getText(file) === "formAction") rule = null;
      else if (!ts.isJsxExpression(parent)) rule = 2;
      if (rule !== null) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
        found.push(`${fileName}:${line + 1} ${node.text} (rule ${rule})`);
      }
    } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && props.has(node.expression.text)) {
      const name = node.expression.text;
      if (!HANDED_ANSWERED.has(`${fileName} ${name}`) && !answered(node, runners)) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
        found.push(`${fileName}:${line + 1} ${name} (rule 3)`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const src = join(process.cwd(), "src");

function productFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        if (entry !== "generated") walk(full);
      } else if (/\.tsx?$/.test(entry) && !/\.(test|dbtest)\.tsx?$/.test(entry)) out.push(full);
    }
  };
  walk(src);
  return out;
}

/** Does a specifier name one of these files? Our own source only: a package holds no action of ours. */
function names(files: ReadonlySet<string>, from: string, specifier: string): boolean {
  const base = specifier.startsWith("@/")
    ? join(src, specifier.slice(2))
    : specifier.startsWith(".")
      ? resolve(dirname(from), specifier)
      : null;
  if (base === null) return false;
  return [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].some((p) => files.has(p));
}

describe("the scanner can fail", () => {
  const scan = (body: string): string[] =>
    unansweredIn(`"use client";\nimport { save, load, type Saved } from "./actions";\n${body}`, "f.tsx", () => true);

  it("rule 1: a bare call, one in a transition, and one whose `try` is outside the transition", () => {
    expect(
      scan(`
        const a = async () => { await save(1); };
        const b = () => start(async () => { const r = await save(1); if (!r.ok) toast.error(r.message); });
        const c = async () => { try { start(async () => { await save(1); }); } catch {} };
        const d = async () => { try { await save(1); } finally { setBusy(false); } };
        useEffect(() => { void load().then((r) => setRows(r)); }, []);`),
    ).toEqual([
      "f.tsx:4 save (rule 1)",
      "f.tsx:5 save (rule 1)",
      "f.tsx:6 save (rule 1)",
      "f.tsx:7 save (rule 1)",
      "f.tsx:8 load (rule 1)",
    ]);
  });

  it("rule 2: handed to `useActionState`, or put somewhere the scanner cannot follow", () => {
    expect(
      scan(`
        const [state, action] = useActionState(save, null);
        const verb = editing ? save : load;`),
    ).toEqual(["f.tsx:4 save (rule 2)", "f.tsx:5 save (rule 2)", "f.tsx:5 load (rule 2)"]);
  });

  it("rule 2: into a row menu's item as its `formAction`, and as nothing else there", () => {
    expect(scan(`const items = [{ key: "a", formAction: save }, { key: "b", onSelect: load }];`)).toEqual(["f.tsx:3 load (rule 2)"]);
    // Which is somebody who waits for a no.
    expect(readFileSync(join(process.cwd(), "src/components/semantic/row-actions.tsx"), "utf8")).toContain(
      "const r = await reach(() => action(fd));",
    );
  });

  it("a function of the file's own is a runner only when it answers for what it is handed", () => {
    expect(
      scan(`
        const edit = (row, fn) => run(async () => { const r = await fn(); return row.billed ? note(r) : r; });
        const bulk = (fn, said) => { start(async () => { const r = await reach(fn); say(said(r)); }); };
        const quiet = async (fn) => { try { return await fn(); } catch { return null; } };
        const over = (fn) => edit(row, fn);
        const bare = (fn) => { start(async () => { await fn(); }); };
        const half = (fn) => { reach(fn); fn(); };
        edit(row, () => save(1)); bulk(() => save(1)); quiet(() => save(1)); over(() => save(1));
        bare(() => save(1));
        half(() => save(1));`),
    ).toEqual(["f.tsx:11 save (rule 1)", "f.tsx:12 save (rule 1)"]);
  });

  it("a file's own `run` is judged like any other, and a hook's keeps its word under another name", () => {
    expect(
      scan(`
        const Good = () => { const { pending, run: keep } = useRun(); const run = (fn) => keep(() => fn().finally(tell)); run(() => save(1)); };
        const load2 = useReach("loads");
        load2(() => load());`),
    ).toEqual([]);
    expect(
      scan(`
        const run = (fn) => start(async () => { const r = await fn(); if (r.ok) say(r); });
        run(() => save(1));`),
    ).toEqual(["f.tsx:5 save (rule 1)"]);
  });

  it("rule 3: an action handed in as a prop is answered where it is called", () => {
    expect(
      scan(`
        type Props = { assign: (id: string) => Promise<Result>; onPick: (id: string) => void; onCommit?: (v: string) => void | Promise<boolean> };
        function Panel({ assign, onPick, onCommit }: Props) {
          const bad = () => start(async () => { const r = await assign("a"); });
          const good = () => run(() => assign("a"));
          onPick("a"); onCommit?.("a");
        }`),
    ).toEqual(["f.tsx:6 assign (rule 3)"]);
  });

  it("passes a runner, a caught call, a caught chain, `useFormAction` and a component's prop", () => {
    expect(
      scan(`
        type R = Awaited<ReturnType<typeof save>>;
        const a = () => start(async () => { const r = await reach(() => save(1)); });
        const b = () => run(() => save(1), () => setOpen(false));
        const c = () => commit(next, () => save({ next }));
        const d = async () => { try { await save(1); } catch (e) { say(e); } };
        const e = () => { void load().then((r) => save(r)).catch(() => null); };
        const [state, action] = useFormAction(save);
        const [other, post] = useFormAction((prev, form) => save(prev, trimmed(form)));
        const f = <AutoForm action={save} />;
        // save() in a comment, "save()" in a string: neither is a call
        const g = "save(1)";`),
    ).toEqual([]);
  });
});

describe("no server action is called from the browser with nobody waiting for a no", () => {
  const files = productFiles().map((path) => {
    const source = readFileSync(path, "utf8");
    return { path, name: relative(src, path).split(sep).join("/"), source, directive: directiveOf(source) };
  });
  const client = files.filter((f) => f.directive === "use client");

  it("scans the product source", () => {
    expect(client.length).toBeGreaterThan(200);
    expect(client.map((f) => f.name)).toContain("components/shell/quick-create.tsx");
  });

  it("finds none", () => {
    const server = new Set(files.filter((f) => f.directive === "use server").map((f) => f.path));
    expect(server.size).toBeGreaterThan(30);
    const found = client.flatMap((f) => unansweredIn(f.source, f.name, (specifier) => names(server, f.path, specifier)));
    expect(found).toEqual([]);
  });

  it("draws no raw form on a page the server draws, but the ones with nothing to fill in", () => {
    const raw = files.filter((f) => f.directive === null && /<form\b[^>]*\saction=\{/.test(f.source.replace(/\/\*[\s\S]*?\*\//g, "")));
    expect(raw.map((f) => f.name).sort()).toEqual(RAW_FORMS);
  });
});
