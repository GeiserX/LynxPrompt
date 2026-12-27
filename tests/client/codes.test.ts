// @vitest-environment node
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { check, Problem } from "../../packages/client/src";
import { Workspace } from "../../packages/client/src/places";
import errors from "../../spec/errors.json";

// One folder that seems to hold many others, so that no test has to make them
const many = vi.hoisted(() => ({ folder: "", count: 0 }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  const readdirSync = (path: string, ...more: []) =>
    path.replace(/[\\/]$/, "") === many.folder ? Array.from({ length: many.count }, (_, i) => ({ name: `d${i}`, isDirectory: () => true, isSymbolicLink: () => false })) : real.readdirSync(path, ...more);
  return { ...real, readdirSync };
});

// The codes and results that `--json` gives, read from the source, against the list in cli/README.md.
const SOURCES = ["cli/src/index.ts", ...readdirSync("packages/client/src").map((name) => `packages/client/src/${name}`)];
/** The codes that the source gives a `Problem`, and the variables that it takes one from. */
function codesIn(source: string): { codes: string[]; from: string[] } {
  const [codes, from] = [new Set<string>(), new Set<string>()];
  const take = (code: ts.Expression): void => {
    if (ts.isStringLiteral(code)) codes.add(code.text);
    else if (ts.isConditionalExpression(code)) [code.whenTrue, code.whenFalse].forEach(take);
    else from.add(code.getText());
  };
  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && node.expression.getText() === "Problem") take(node.arguments![0]);
    // `stop` in http.ts takes the code as its second argument
    if (ts.isParameter(node) && node.name.getText() === "code" && node.initializer) take(node.initializer);
    if (ts.isCallExpression(node) && node.expression.getText() === "stop" && node.arguments[1]) take(node.arguments[1]);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true));
  return { codes: [...codes].sort(), from: [...from].sort() };
}
/** The values of `result` in a type such as `Pulled`. */
const resultsOf = (file: string) => [.../^.*\bresult: ((?:"[^"]+"(?: \| )?)+)/m.exec(readFileSync(file, "utf8"))![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);

describe("the codes and results of --json", () => {
  it("the page of the CLI lists every code of an error, and nothing else", () => {
    expect(codesIn(`new Problem(a ? "x" : b.code, line); const stop = (why, code = "y") => {}; stop(why, "z");`)).toEqual({ codes: ["x", "y", "z"], from: ["b.code"] });
    const all = SOURCES.map((file) => codesIn(readFileSync(file, "utf8")));
    const page = readFileSync("cli/README.md", "utf8").replaceAll("\r\n", "\n");
    const table = /\n\| Code \| Meaning \|\n(.*?)\n\n/s.exec(page)?.[1] ?? "";
    expect([...table.matchAll(/^\| `(\w+)` \| \S/gm)].map((m) => m[1])).toEqual([...new Set(all.flatMap((a) => a.codes))].sort());
    // What passes a code on takes it from another problem, from the server or from a rule of the contract. The page names the list of these two
    expect([...new Set(all.flatMap((a) => a.from))].sort()).toEqual(["code", "error.code"]);
    expect(page).toContain("/spec/errors.json)");
    const rules = [.../code: (.*),/.exec(readFileSync("packages/core/src/refused.ts", "utf8"))![1].matchAll(/"(\w+)"/g)].map((m) => m[1]);
    expect(rules).toContain("path_refused");
    for (const code of rules) expect(errors.errors).toHaveProperty(code);
    expect(page).toMatch(/`path_refused`, can also come from `lynxp` itself/);
    // The server gives this one for a full account too, also when the files are small
    expect(page).toMatch(/^\| `limit_exceeded` \| .*the account .*`details\.limit`/m);
  });

  it("a refusal by the client over a limit has the details that the page names", () => {
    const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "lynxp-codes-")));
    const env = { HOME: folder, USERPROFILE: folder };
    const detailsOf = (work: () => unknown) => {
      try {
        work();
      } catch (error) {
        if (error instanceof Problem) return [error.code, error.details];
        throw error;
      }
      return null;
    };
    try {
      const project = join(folder, "p");
      mkdirSync(join(project, ".git"), { recursive: true });
      mkdirSync(join(project, "full"));
      for (let i = 0; i < 101; i++) writeFileSync(join(project, "full", `f${i}`), "");
      writeFileSync(join(project, "large"), "");
      truncateSync(join(project, "large"), 5_000_001);
      const { root } = Workspace.open(project, false, env);
      expect(detailsOf(() => root.read("large"))).toEqual(["limit_exceeded", { limit: "unpackedBytesPerVersion", max: 5_000_000, actual: 5_000_001 }]);
      expect(detailsOf(() => root.list("full"))).toEqual(["limit_exceeded", { limit: "filesPerVersion", max: 100, actual: 101 }]);
      Object.assign(many, { folder: project, count: 20_000 });
      expect(detailsOf(() => check({ cwd: project }, env))).toEqual(["limit_exceeded", { limit: "folders", max: 20_000, actual: 20_001 }]);
    } finally {
      many.folder = "";
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it.each([["pull", 6], ["push", 3]])("the page of the CLI lists every result of %s", (name, count) => {
    const values = resultsOf(`packages/client/src/${name}.ts`);
    expect(values).toHaveLength(count);
    const row = new RegExp(`^\\| \`${name}\` \\| .*$`, "m").exec(readFileSync("cli/README.md", "utf8"))![0];
    const said = /`result`(?: of an item)? is (.*?)(?:\.| \|$)/.exec(row)?.[1] ?? "";
    expect([...said.replace(/\(.*?\)/g, "").matchAll(/`([^`]+)`/g)].map((m) => m[1])).toEqual(values);
  });
});
