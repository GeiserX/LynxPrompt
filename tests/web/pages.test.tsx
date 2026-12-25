import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Changes } from "@/components/changes";
import { Markdown, realPlace, webAddress } from "@/components/markdown";
import { tokensOf } from "@/lib/markdown-tokens";
import { Lines } from "@/components/lines";
import { Findings } from "@/components/review";
import { Reviewed } from "@/components/reviewed";
import { Name } from "@/components/text";
import { api, Refusal, textOf } from "@/lib/api";
import { everywhere, hasPlace, login, pull, pullShared } from "@/lib/commands";
import { changesBetween, newFacts } from "@/lib/compare";
import { readEntries, readPicked } from "@/lib/drop";
import { analytics } from "@/lib/env";
import { asSkill, headOf, problemsOf } from "@/lib/files";
import { fits } from "@/lib/room";
import { secretsIn, type Sending } from "@/lib/secrets";
import { useSecrets } from "@/lib/use-secrets";
import { treeOf } from "@/lib/tree";
import type { Review } from "@/lib/types";
import { readSettings } from "@/server/settings";
import { reviewOf } from "../../packages/core/src/findings";
import { asText } from "../../packages/core/src/kinds";
import type { FileContent } from "../../packages/core/src/paths";
import facts from "../../spec/findings.json";

const file = (path: string, text = "", executable = false): FileContent => ({ path, data: new TextEncoder().encode(text), executable });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("the preview of Markdown", () => {
  const html = (text: string) => render(<Markdown>{text}</Markdown>).container;

  it.each([
    "<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "text <b onclick=alert(1)>b</b>", "<svg><script>alert(1)</script></svg>", "<iframe src=https://example.com></iframe>",
    "![a](https://example.com/a.png)", "![a][b]\n\n[b]: https://example.com/a.png", "<style>*{display:none}</style>", "```html\n<script>alert(1)</script>\n```", "| <img src=x> |\n|---|\n| <script>1</script> |",
    "---\nname: <img src=x>\n---\n<script>1</script>",
  ])("makes no element from %j", (text) => {
    const box = html(text);
    expect(box.querySelectorAll("script, img, svg, iframe, style, b, link, object, form")).toHaveLength(0);
    for (const element of box.querySelectorAll("*")) for (const { name } of element.attributes) expect(name).not.toMatch(/^(on|style$|src)/);
  });

  it.each(["javascript:alert(1)", "JaVaScRiPt:alert(1)", "java\tscript:alert(1)", "&#106;avascript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd", "//example.com", "/settings", "notes.md", "https://name:word@example.com"])("does not lead to %j", (href) => {
    expect(webAddress(href)).toBeNull();
    expect(html(`[a](<${href}>)`).querySelectorAll("a")).toHaveLength(0);
  });

  it.each(["mailto:a%", "mailto:%ff@example.com", "mailto:%E0%A4%A@x", "https://%", "https://example.com/%zz", "https://[", "https://a:99999999", "http://\ud800", "https://example.com/\ud800%", "tel:%", "#%", "?%", "//%"])("shows a text with the broken address %j", (address) => {
    for (const text of [`[a](<${address}>)`, `[a](${address})`, `<${address}>`, `![a](${address})`, `[a][b]\n\n[b]: ${address}`, `see ${address} here`, `<a href="${address}">a</a>`, `---\nurl: ${address}\n---\ntext`]) {
      const { container, unmount } = render(<Markdown>{text}</Markdown>);
      expect(container.textContent, text).not.toBe("");
      unmount();
    }
  });
  it("leads to the web without a trace of this page", () => {
    const link = html("[a](https://example.com/x)").querySelector("a")!;
    expect([link.href, link.rel]).toEqual(["https://example.com/x", "noopener noreferrer nofollow ugc"]);
  });

  it("shows what nobody would see, also in code and in addresses", () => {
    for (const text of ["a\u202eb", "`a\u200bb`", "```\na\u202eb\n```", "[x](a\u200bb)", "---\nname: a\u200bb\n---\n"]) expect(html(text).querySelector(".hidden-character"), JSON.stringify(text)).not.toBeNull();
  });

  it("shows a header that sets nothing as nothing, and one that is broken as it is", () => {
    expect(html("---\n---\nText\n").textContent!.trim()).toBe("Text");
    expect(html("---\na: 1\na: 2\n---\nText\n").querySelector("pre")!.textContent).toContain("a: 2");
  });
  it("survives a text that is made to go deep", () => {
    for (const text of [">".repeat(5_000), `${"- ".repeat(3_000)}x`, "[".repeat(5_000), "*".repeat(20_000)]) expect(() => html(text)).not.toThrow();
  });
});

describe("a Markdown file that is made to be slow", () => {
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
  it("shows the whole source instead", () => {
    const text = `# Title\n${"*a_".repeat(5_000)}`;
    expect(tokensOf(text)).toBeNull();
    const { container } = render(<Markdown>{text}</Markdown>);
    expect(container.textContent).toContain("here is its source");
    expect(container.querySelector("pre")!.textContent).toContain(text);
  });
  it("makes no endless row of marks for hidden characters", () => {
    const { container } = render(<Markdown>{"\u200b".repeat(40_000)}</Markdown>);
    expect(container.querySelectorAll("*").length).toBeLessThan(6_000);
  });
  it("still formats a long ordinary file", () => {
    const text = Array.from({ length: 300 }, (_, i) => `## Step ${i}\n\nRun \`make\` and **read** the [log](https://example.com/${i}).\n\n- one\n- two\n`).join("\n");
    expect(tokensOf(text)).not.toBeNull();
  });
});

describe("where a link leads", () => {
  it.each([
    ["the docs", "https://example.com/a", null], ["example.com", "https://example.com/a", null], ["https://example.com/a.md", "https://example.com/a.md", null], ["example.com", "https://www.example.com/", null],
    ["bank.example", "https://example.com/a", "example.com"], ["https://bank.example/login", "https://example.com/", "example.com"], ["bank\u3002example", "https://example.com/", "example.com"],
    ["example.com@bank.example", "https://example.com/", "example.com"], ["mail us", "mailto:a@example.com", null], ["a@example.com", "mailto:a@example.com", null], ["a@bank.example", "mailto:a@example.com", "a@example.com"],
  ])("%j to %s", (words, to, real) => expect(realPlace(words, to)).toBe(real));
  it("is said beside words that name another place", () => {
    const { container } = render(<Markdown>{"[**bank**.example](https://example.com/a) [docs](https://example.com)"}</Markdown>);
    expect(container.textContent).toContain("bank.example (leads to example.com) docs");
    expect(container.textContent!.match(/leads to/g)).toHaveLength(1);
  });
});

describe("names", () => {
  it("keep their direction, and are no markup", () => {
    const { container } = render(<Name>{"<b>دليل</b>\u202e"}</Name>);
    expect(container.querySelector("bdi")!.textContent).toBe("<b>دليل</b>U+202E");
    expect(container.querySelector("b")).toBeNull();
  });
});

describe("facts about files", () => {
  it.each(Object.keys(facts.facts))("%s has words of its own", (fact) => {
    const { container } = render(<Findings findings={[{ path: "a.md", line: null, fact }]} />);
    expect(container.querySelectorAll("li")).toHaveLength(1);
    expect(container.querySelector("strong")!.textContent).toMatch(/^[A-Z][^_]+$/);
  });
  it("count the lines as the page numbers them, also behind a lone carriage return", () => {
    const text = "one\r\ntwo\rthree\n!`ls`\n";
    const { findings } = reviewOf("skill", [file("a.md", text)], { itemId: null, version: null });
    expect(findings.map((f) => [f.fact, f.line])).toEqual([["hidden_character", 2], ["shell_line", 4]]);
    const { container } = render(<Lines text={text} label="a.md" />);
    expect([...container.querySelectorAll("pre > span")].map((line) => line.textContent)).toEqual(["one\n", "twoU+000D\n", "three\n", "!`ls`\n"]);
  });
});

describe("what is new in a version", () => {
  const before = [file("a.md", "one\ntwo\n"), file("run.sh", "x"), file("gone.md")];
  it("tells the changes apart", () => {
    const after = [file("a.md", "one\n2\n"), file("run.sh", "x", true), file("new.md")];
    expect(changesBetween(before, after).map((c) => [c.path, c.what])).toEqual([["a.md", "changed"], ["gone.md", "deleted"], ["new.md", "added"], ["run.sh", "switched"]]);
    const { container } = render(<Changes kind="skill" before={before} after={after} />);
    expect([...container.querySelectorAll(".add, .del")].map((line) => line.textContent)).toEqual(["-two\n", "+2\n"]);
    expect(container.textContent).toContain("Files marked as executable");
  });
  it("counts the changed lines that it leaves out", () => {
    const text = (mark: string) => Array.from({ length: 4_100 }, (_, i) => `${i}${i % 10 === 4 ? mark : ""}\n`).join("");
    const { container } = render(<Changes kind="skill" before={[file("a.md", text(""))]} after={[file("a.md", text("x"))]} />);
    const seen = container.querySelectorAll(".add, .del").length;
    expect(seen).toBeLessThan(820);
    expect(container.textContent).toContain(`${820 - seen} changed lines not shown here`);
  });
  it("names a change that no line shows", () => {
    const said = (before: string, after: string) => render(<Changes kind="skill" before={[file("a.md", before)]} after={[file("a.md", after)]} />).container.textContent;
    expect(said("a\r\n", "a\n")).toMatch(/line end/i);
    expect(said("a\n", "a")).toMatch(/last line/i);
  });
  it("does not call a finding new because its line moved, and counts equal ones", () => {
    const line = "!`ls`\n";
    expect(newFacts("skill", [file("a.md", line)], [file("a.md", `\n\n${line}`)])).toEqual([]);
    expect(newFacts("skill", [file("a.md", line)], [file("a.md", line + line)])).toHaveLength(1);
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
    document.body.innerHTML = "<main></main>";
    await api("GET", "/me");
    expect(fetch.mock.calls.map(([, init]: any) => init.headers["X-For-Account"])).toEqual(["u1", undefined, undefined]);
  });
  it("say who is signed in now when it is somebody else", async () => {
    vi.stubGlobal("fetch", async (url: string) => (url.endsWith("/me") ? Response.json({ account: { email: "sam@example.com" } }) : Response.json({ error: "other_account" }, { status: 409 })));
    await expect(api("POST", "/collections", { json: {} })).rejects.toMatchObject({ code: "other_account", message: expect.stringContaining("sam@example.com") });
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
  });
});

describe("a change that can make files public", () => {
  const review = (more: Partial<Review> = {}): Review => ({ itemId: "1", version: 1, updatedAt: "2026-01-01T00:00:00.000Z", name: "Notes", description: null, files: [{ path: "a.md", size: 1, executable: false }], findings: [], ...more });
  const button = () => screen.getByRole("button", { name: "Move" }) as HTMLButtonElement;

  it("goes out with exactly the review that the person has seen, and only after they said so", async () => {
    const sent: unknown[] = [];
    const reviews = [review({ description: "Password: hunter2hunter2", findings: [{ path: "key.md", line: 1, fact: "secret_like_text" }] })];
    const send = async (seen: Review[] | null) => { sent.push(seen); if (!seen) throw new Refusal("review_required", { reviews }); };
    render(<Reviewed act={send} action="Move" close={() => {}}>text</Reviewed>);
    fireEvent.click(button());
    await waitFor(() => screen.getByText("Text that looks like a password or key"));
    screen.getByText("Password: hunter2hunter2");
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "What becomes public" }));
    expect(button().disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(button());
    await waitFor(() => expect(sent).toEqual([null, reviews]));
  });
  it("asks again for another target, and again for the first one", async () => {
    const sent: [string, boolean][] = [];
    const show = (to: string) => <Reviewed about={to} act={async (seen) => { sent.push([to, seen !== null]); if (!seen) throw new Refusal("review_required", { reviews: [review()] }); }} action="Move" close={() => {}}>text</Reviewed>;
    const { rerender } = render(show("a"));
    fireEvent.click(button());
    fireEvent.click(await screen.findByRole("checkbox"));
    for (const to of ["b", "a"]) {
      rerender(show(to));
      expect(screen.queryByRole("checkbox")).toBeNull();
      fireEvent.click(button());
      expect(((await screen.findByRole("checkbox")) as HTMLInputElement).checked).toBe(false);
    }
    expect(sent).toEqual([["a", false], ["b", false], ["a", false]]);
  });
  it("shows what is there now when it changed after the look, and asks again", async () => {
    let there = review();
    const send = async (seen: Review[] | null) => {
      if (!seen) throw new Refusal("review_required", { reviews: [there] });
      if (seen[0].updatedAt !== there.updatedAt) throw new Refusal("review_outdated");
    };
    render(<Reviewed act={send} action="Move" close={() => {}}>text</Reviewed>);
    fireEvent.click(button());
    fireEvent.click(await screen.findByRole("checkbox"));
    there = review({ name: "Another name", updatedAt: "2026-01-02T00:00:00.000Z" });
    fireEvent.click(button());
    await screen.findByText("Another name");
    screen.getByText(/Something changed while you looked at it/);
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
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
  });
});

describe("the room of a view", () => {
  const big = [["characters", "x".repeat(300_001)], ["lines", "\n".repeat(20_001)], ["hidden characters", "\u200b".repeat(5_001)]] as const;
  it.each(big)("has an end for %s", (_, text) => {
    expect(fits([text.slice(1)])).toBe(true);
    expect(fits([text])).toBe(false);
    expect(fits([text.slice(0, text.length / 2), text.slice(0, text.length / 2 + 2)])).toBe(false);
  });
  it.each(big)("ends the file, the preview and the changes with a note about %s", (_, text) => {
    const views = [<Lines key="l" text={text} label="a.md" />, <Markdown key="m">{text}</Markdown>, <Markdown key="h">{`---\nname: ${text.replaceAll("\n", "\n#")}\n---\n`}</Markdown>, <Changes key="c" kind="skill" publicly before={[]} after={[file("a.md", text)]} />];
    for (const view of views) {
      const html = renderToStaticMarkup(view);
      expect(html.match(/<\w/g)!.length).toBeLessThan(45_000);
      expect(html).toMatch(/a part of the file|not shown here|Download it|not show everything/i);
    }
  });
});
