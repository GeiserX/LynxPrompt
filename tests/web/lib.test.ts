import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, apiAll, Refusal, textOf } from "@/lib/api";
import { everywhere, hasPlace, login, pull, pullShared } from "@/lib/commands";
import { changesBetween, newFacts } from "@/lib/compare";
import { readEntries, readPicked } from "@/lib/drop";
import { analytics } from "@/lib/env";
import { asSkill, headOf, problemsOf } from "@/lib/files";
import { MOST_CHARACTERS, tokensOf } from "@/lib/markdown-tokens";
import { fits, roomFor } from "@/lib/room";
import { secretsIn, type Sending } from "@/lib/secrets";
import { treeOf } from "@/lib/tree";
import { useSecrets } from "@/lib/use-secrets";
import { readSettings } from "@/server/settings";
import { listQuery } from "@/server/web";
import { asText } from "../../packages/core/src/kinds";
import type { FileContent } from "../../packages/core/src/paths";
import { Refused } from "../../packages/core/src/refused";

const file = (path: string, text = "", executable = false): FileContent => ({ path, data: new TextEncoder().encode(text), executable });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ""; });

describe("what is new in a version", () => {
  it("tells the changes apart", () => {
    const before = [file("a.md", "one\ntwo\n"), file("run.sh", "x"), file("gone.md")];
    const after = [file("a.md", "one\n2\n"), file("run.sh", "x", true), file("new.md")];
    expect(changesBetween([...before, file("same.md", "x")], [...after, file("same.md", "x")]).map((c) => [c.path, c.what])).toEqual([["a.md", "changed"], ["gone.md", "deleted"], ["new.md", "added"], ["run.sh", "switched"]]);
  });
  it("does not call a finding new because its line moved, and counts equal ones", () => {
    const line = "!`ls`\n";
    expect(newFacts("skill", [file("a.md", line)], [file("a.md", `\n\n${line}`)])).toEqual([]);
    expect(newFacts("skill", [file("a.md", line)], [file("a.md", line + line)])).toHaveLength(1);
    const binary = { ...file("a.bin"), data: new Uint8Array([0, 255]) };
    expect(newFacts("skill", [], [binary]).map((f) => f.fact)).toEqual(["binary"]);
    expect(newFacts("skill", [binary], [binary])).toEqual([]);
    expect(newFacts("skill", [file("a.md", `a\n${line}b\n`)], [file("a.md", `a\rb\n${line}c\n`)]).map((f) => f.fact)).toEqual(["hidden_character"]);
  });
});

describe("a tree of files", () => {
  it("puts folders first", () => {
    const tree = treeOf([file("SKILL.md"), file("a/b/c.md"), file("a/d.md"), file("z/e.md")]);
    expect(tree.map((b) => b.name)).toEqual(["a", "z", "SKILL.md"]);
    expect(tree[0].inside.map((b) => b.path)).toEqual(["a/b", "a/d.md"]);
  });
});

describe("a dropped folder", () => {
  const entry = (name: string, inside?: object[]) => {
    let left = inside ? [...inside] : [];
    return inside
      // A browser hands out a folder in parts
      ? { name, isFile: false, createReader: () => ({ readEntries: (done: (e: object[]) => void) => { done(left.slice(0, 2)); left = left.slice(2); } }) }
      : { name, isFile: true, file: (done: (f: unknown) => void) => done({ size: 1, arrayBuffer: async () => new TextEncoder().encode(name === "run" ? "#!/bin/sh" : "x").buffer }) };
  };
  it("is read to its end, without what never belongs to an item", async () => {
    const top = entry("skill", [entry("1"), entry("2"), entry("3"), entry(".git", [entry("HEAD")]), entry("node_modules", [entry("x")]), entry("sub", [entry("run")])]);
    const { files, skipped } = await readEntries([top] as unknown as FileSystemEntry[]);
    expect(files.map((f) => [f.path, f.executable])).toEqual([["skill/1", false], ["skill/2", false], ["skill/3", false], ["skill/sub/run", true]]);
    expect(skipped).toEqual(["skill/.git", "skill/node_modules"]);
  });
  it("is refused when its folders never end, before they are read", async () => {
    let made = 0;
    const endless = (): object => ({ name: "a", isFile: false, createReader: () => { let first = true; made++; return { readEntries: (done: (e: object[]) => void) => { done(first ? [endless()] : []); first = false; } }; } });
    await expect(readEntries([endless()] as unknown as FileSystemEntry[])).rejects.toMatchObject({ code: "limit_exceeded", details: { limit: "depth" } });
    expect(made).toBeLessThan(100);
    const wide = entry("top", Array.from({ length: 10_001 }, () => entry("empty", [])));
    await expect(readEntries([wide] as unknown as FileSystemEntry[])).rejects.toMatchObject({ code: "limit_exceeded", details: { limit: "folders" } });
  });
  it("is refused when it is far too large", async () => {
    await expect(readPicked([{ name: "a", size: 60_000_000 }] as unknown as File[])).rejects.toMatchObject({ code: "limit_exceeded" });
  });
});

describe("a command as a skill", () => {
  it.each([["commands/Fix The Bug.md", "Do it: \"now\"\n", "fix-the-bug", 'Do it: "now"'], ["AGENTS.md", "---\ndescription: Known\n---\n# Title\n", "agents", "Known"], ["日本.md", "", "my-skill", "Say here when an agent should use this skill."]])("%s", (path, text, name, description) => {
    const files = asSkill(path, text);
    expect(headOf(files[0])).toEqual({ name, description });
    expect(problemsOf("skill", files)).toEqual([]);
    expect(asText(files[0].data)).toContain(text.replace(/^---[^]*---\n/, ""));
  });
});

describe("commands", () => {
  const origin = "https://example.com";
  it("name the server by the address, and need no variables of a shell", () => {
    expect([login(origin), pull(origin, "abc"), pull(origin, "abc", "def", " -g")]).toEqual([
      "npx lynxprompt login --server https://example.com", "npx lynxprompt pull https://example.com/c/abc", "npx lynxprompt pull https://example.com/c/abc/def -g",
    ]);
    expect([pullShared(origin, "lpr_1"), pullShared(origin, "lpr_1", "def")]).toEqual(['npx lynxprompt pull "https://example.com/share#lpr_1"', 'npx lynxprompt pull "https://example.com/share#lpr_1" def']);
    expect(login("http://[::1]:3000")).toBe('npx lynxprompt login --server "http://[::1]:3000"');
  });
  it.each([
    [{ kind: "skill", file: "SKILL.md" }, true, " -g"],
    [{ kind: "instructions", file: "AGENTS.md" }, true, null],
    [{ kind: "instructions", file: "notes.md" }, false, null],
    [{ kind: "instructions", file: "go.md", repositoryPath: ".claude/commands" }, true, null],
    [{ kind: "agent", file: "a.md" }, true, " -g --for claude-code"],
    [{ kind: "agent", file: "a.md", repositoryPath: "docs" }, false, null],
    [{ kind: "agent", file: "reviewer.md", repositoryPath: ".cursor/agents" }, true, " -g --for cursor"],
    [{ kind: "agent", file: "a.md", repositoryPath: ".claude/agents" }, true, " -g --for claude-code"],
    [{ kind: "mcp", file: "servers.json" }, true, null],
  ] as const)("knows the place of %j", (item, has, all) => {
    expect([hasPlace(item), everywhere(item)]).toEqual([has, all]);
  });
});

describe("the counter", () => {
  beforeEach(() => { vi.stubEnv("UMAMI_SCRIPT_URL", "https://stats.example.org/s.js"); vi.stubEnv("NEXT_PUBLIC_UMAMI_WEBSITE_ID", "usual"); });
  it("takes the id of the host, on the open pages only", () => {
    vi.stubEnv("UMAMI_WEBSITE_IDS_BY_HOST", '{"b.example.com":"b"}');
    expect(analytics("b.example.com:443", "/")?.id).toBe("b");
    expect(analytics("toString", "/public")?.id).toBe("usual");
    expect(analytics("b.example.com", "/c/abc")).toBeNull();
    vi.stubEnv("UMAMI_WEBSITE_IDS_BY_HOST", "broken");
    expect(analytics("b.example.com", "/")?.id).toBe("usual");
    vi.stubEnv("UMAMI_SCRIPT_URL", "javascript:1");
    expect(analytics("b.example.com", "/")).toBeNull();
    vi.stubEnv("UMAMI_SCRIPT_URL", "");
    expect(analytics(null, "/")).toBeNull();
    vi.stubEnv("UMAMI_SCRIPT_URL", "https://stats.example.org/s.js");
    vi.stubEnv("UMAMI_WEBSITE_IDS_BY_HOST", '{"b.example.com":5}');
    expect([analytics(null, "/")?.id, analytics("B.example.com.", "/")?.id]).toEqual(["usual", "usual"]);
  });
});

describe("the settings of the pages", () => {
  const good = { NEXTAUTH_URL: "https://example.com", NEXTAUTH_SECRET: "s" };
  it("take the texts of the operator from files, and refuse a version without one", () => {
    const terms = join(mkdtempSync(join(tmpdir(), "terms-")), "terms.md");
    writeFileSync(terms, "# Terms\n");
    expect(readSettings(good).site).toEqual({ name: "LynxPrompt" });
    expect(readSettings({ ...good, TERMS_FILE: terms, TERMS_VERSION: "1", APP_NAME: "Tools" }).site).toMatchObject({ terms: "# Terms\n", name: "Tools" });
    expect(() => readSettings({ ...good, PRIVACY_VERSION: "1" })).toThrow("PRIVACY_FILE");
    expect(() => readSettings({ ...good, NEXTAUTH_URL: "https://a$(x).example" })).toThrow("NEXTAUTH_URL");
    expect(() => readSettings({ ...good, TERMS_FILE: "/no/such/file" })).toThrow("TERMS_FILE");
    expect(() => readSettings({ ...good, ENABLE_TURNSTILE: "true", TURNSTILE_SECRET_KEY: "s" })).toThrow("NEXT_PUBLIC_TURNSTILE_SITE_KEY");
  });
});

describe("requests to the API", () => {
  it("say for which account the page was made, but never beside a read link", async () => {
    const fetch = vi.fn(async () => Response.json({}));
    vi.stubGlobal("fetch", fetch);
    document.body.innerHTML = '<main data-account="u1"></main>';
    await api("POST", "/collections", { json: {} });
    await api("GET", "/me", { bearer: "lpr_1" });
    document.body.innerHTML = '<main data-account="nobody"></main>';
    await api("GET", "/me");
    expect(fetch.mock.calls.map(([, init]: any) => init.headers["X-For-Account"])).toEqual(["u1", undefined, "nobody"]);
  });
  it("say who is signed in now when it is somebody else", async () => {
    vi.stubGlobal("fetch", async (url: string) => (url.endsWith("/me") ? Response.json({ account: { email: "sam@example.com" } }) : Response.json({ error: "other_account" }, { status: 409 })));
    await expect(api("POST", "/collections", { json: {} })).rejects.toMatchObject({ code: "other_account", message: expect.stringContaining("sam@example.com") });
  });
  it("say so to a guest too, and without a name when nobody knows it", async () => {
    document.body.innerHTML = '<main data-account="nobody"></main>';
    vi.stubGlobal("fetch", async (url: string) => (url.endsWith("/me") ? new Response("x") : Response.json({ error: "other_account" }, { status: 409 })));
    await expect(api("GET", "/items")).rejects.toMatchObject({ message: expect.stringMatching(/^Somebody else is signed in here now, and this page was opened before that/) });
  });
  it("read a list to its end, page after page, with the same question", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => { asked.push(url); return Response.json(asked.length < 3 ? { data: [asked.length], nextCursor: `c${asked.length}` } : { data: [3], nextCursor: null }); });
    const parts: number[][] = [];
    expect(await apiAll<number>("/items", { kind: "skill" }, { each: (rows) => { parts.push(rows); } })).toEqual([1, 2, 3]);
    expect(parts).toEqual([[1], [2], [3]]);
    expect(asked).toEqual(["", "&cursor=c1", "&cursor=c2"].map((more) => `/api/v2/items?kind=skill&limit=100${more}`));
  });
  it("send a read link alone, never beside the session", async () => {
    const fetch = vi.fn(async () => Response.json({}));
    vi.stubGlobal("fetch", fetch);
    await api("GET", "/me", { bearer: "lpr_1" });
    await api("GET", "/me");
    expect(fetch.mock.calls.map(([, init]: any) => [init.credentials, init.headers.Authorization])).toEqual([["omit", "Bearer lpr_1"], ["same-origin", undefined]]);
  });
  it("say what went wrong, also without an answer or with a page of a proxy", async () => {
    vi.stubGlobal("fetch", async () => { throw new TypeError("network"); });
    await expect(api("GET", "/me")).rejects.toMatchObject({ code: "offline" });
    vi.stubGlobal("fetch", async () => new Response("<html>", { status: 502 }));
    await expect(api("GET", "/me")).rejects.toMatchObject({ code: "offline" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(textOf(new Error("secret detail"))).not.toContain("secret");
    // What the page itself refuses has the same words, and so has a proxy with limits of its own
    expect(textOf(new Refused("limit_exceeded", { limit: "folders", max: 10_000, actual: 10_001 }))).toContain("10,000 folders and files");
    expect(textOf(new Refused("limit_exceeded", { limit: "depth", max: 60, actual: 61 }))).toContain("60 folders inside each other");
    vi.stubGlobal("fetch", async () => new Response("<html>", { status: 413 }));
    await expect(api("POST", "/items", { json: {} })).rejects.toMatchObject({ code: "request_too_large" });
    vi.stubGlobal("fetch", async () => new Response("<html>", { status: 403 }));
    await expect(api("GET", "/me")).rejects.toMatchObject({ code: "" });
  });
});

describe("the question about passwords", () => {
  const secret = `key: ${"AKIA" + "A".repeat(16)}`;
  const one = (files: FileContent[], texts = {}): Sending[] => [{ kind: "instructions", files, texts }];
  it("looks at files, their names and every text", () => {
    expect(secretsIn(one([file("a.md", "text")], { "The note": "fine" }))).toBeNull();
    expect(secretsIn(one([file("a.md", secret)]))?.findings.map((f) => f.path)).toEqual(["a.md"]);
    expect(secretsIn(one([file(".env", "A=1")]))?.findings.map((f) => f.fact)).toEqual(["secret_file_name"]);
    expect(secretsIn(one([], { "The note": secret, "The name": "x" }))?.texts).toEqual(["The note"]);
    expect(secretsIn(one([file(`${secret.slice(5)}.md`)]))?.texts).toEqual(["The name of a file"]);
  });
  it("takes the answer for exactly that content", () => {
    const { result } = renderHook(useSecrets);
    const pass = (sent: Sending[]) => { let ok = false; act(() => { ok = result.current.pass(sent); }); return ok; };
    expect(pass(one([file("a.md", secret)]))).toBe(false);
    act(() => result.current.clear());
    expect(pass(one([file("a.md", secret)]))).toBe(true);
    expect(pass(one([file("a.md", `${secret} `)]))).toBe(false);
    expect(pass(one([file("a.md", secret)], { "The note": secret }))).toBe(false);
    expect(result.current.question(one([file("a.md", "taken out")]))).toBeNull();
    // Another kind, one more file and a text that was empty are something else, and an empty text is none
    act(() => result.current.clear());
    expect(pass(one([file("a.md", secret)], { "The note": secret, "The name": "" }))).toBe(true);
    expect(pass([{ kind: "skill", files: [file("a.md", secret)], texts: { "The note": secret } }])).toBe(false);
    expect(result.current.question([{ kind: "skill", files: [file("a.md", secret)], texts: { "The note": secret } }])).toMatchObject({ texts: ["The note"] });
    expect(pass(one([file("a.md", secret), file("b.md")], { "The note": secret }))).toBe(false);
  });
});

describe("the room of a view", () => {
  const big = [["characters", "x".repeat(300_001)], ["lines", "\n".repeat(20_001)], ["hidden characters", "\u200b".repeat(5_001)]] as const;
  it.each(big)("has an end for %s", (_, text) => {
    expect(fits([text.slice(1)])).toBe(true);
    expect(fits([text])).toBe(false);
    expect(fits([text.slice(0, text.length / 2), text.slice(0, text.length / 2 + 2)])).toBe(false);
    const room = roomFor();
    expect([room(text) < text.length, room("a")]).toEqual([true, 0]);
  });
});

describe("Markdown that is taken apart", () => {
  const texts: [string, string][] = [
    ["marks", "*a_"], ["openers", "**a"], ["brackets", "["], ["links", "[a]("], ["angles", "<"], ["code", "`a``"], ["quotes", "> "], ["lists", "- "], ["rows", "a|b\n-|-\n"],
    ["items without an end", "  \n*  \n|-"], ["comments in quotes", "  \n><!--\n<a"], ["numbers", "1.\t ]\n"], ["images", "![a]("], ["names", "[a]: b\n"],
  ];
  it.each(texts)("%s: is shown without delay, formatted or as its source", (_, unit) => {
    for (const size of [3_000, 50_000, 500_000]) {
      const text = unit.repeat(size / unit.length);
      const start = performance.now();
      tokensOf(text);
      // About 0.1 s at most on a quiet computer. Without the bound some of them take minutes
      expect(performance.now() - start, `${size}`).toBeLessThan(1_000);
    }
  });
  it("still formats a long ordinary file", () => {
    const text = Array.from({ length: 300 }, (_, i) => `## Step ${i}\n\nRun \`make\` and **read** the [log](https://example.com/${i}).\n\n- one\n- two\n`).join("\n");
    expect(tokensOf(text)).not.toBeNull();
  });
  it("is left alone when it is too long, too deep or too much", () => {
    const line = "Text\n\n";
    expect(tokensOf(line.repeat(MOST_CHARACTERS / line.length + 1))).toBeNull();
    expect(tokensOf(line.repeat(MOST_CHARACTERS / line.length - 1))).toBeNull();
    expect([24, 25, 200].map((depth) => tokensOf(`${"> ".repeat(depth)}x`) === null)).toEqual([true, true, true]);
    expect(tokensOf(`${"> ".repeat(10)}x`)).not.toBeNull();
    expect(tokensOf(`# Title\n${"*a_".repeat(5_000)}`)).toBeNull();
  });
});

describe("the place in a list", () => {
  it("goes on to the list as it stands in the address, and the search words within their limit", () => {
    for (const cursor of ["abc", "%%%", "a b"]) expect(listQuery({ cursor }).cursor).toBe(cursor);
    expect([listQuery({ cursor: "" }), listQuery({ cursor: ["a", "b"] })]).toEqual([{ sort: "updated" }, { sort: "updated" }]);
    expect(listQuery({ q: ` a\0\ud800${"b".repeat(5_000)} ` }).q).toMatch(/^a\ufffdb+$/);
    expect(listQuery({ q: "b".repeat(5_000) }).q!.length).toBeLessThan(1_000);
  });
  it("knows the kinds and the two orders, and takes nothing else for one", () => {
    expect(listQuery({ kind: "mcp", sort: "name" })).toEqual({ kind: "mcp", sort: "name" });
    for (const other of ["", "toString", ["mcp", "name"]]) expect(listQuery({ kind: other, sort: other })).toEqual({ sort: "updated" });
  });
});
