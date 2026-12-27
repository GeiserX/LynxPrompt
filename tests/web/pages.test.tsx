import { render, screen, waitFor } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Changes } from "@/components/changes";
import { Visit } from "@/components/controls";
import { FileView } from "@/components/file-view";
import { Markdown, realPlace, webAddress } from "@/components/markdown";
import { Lines } from "@/components/lines";
import { Findings } from "@/components/review";
import { Reviewed } from "@/components/reviewed";
import { Name } from "@/components/text";
import { Refusal } from "@/lib/api";
import type { Review } from "@/lib/types";
import { reviewOf } from "../../packages/core/src/findings";
import type { FileContent } from "../../packages/core/src/paths";
import facts from "../../spec/findings.json";

const file = (path: string, text = "", executable = false): FileContent => ({ path, data: new TextEncoder().encode(text), executable });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("the preview of Markdown", () => {
  const html = (text: string) => render(<Markdown>{text}</Markdown>).container;
  it("reads the first line without the byte order mark in front of it, and shows a second one", () => {
    expect(html("\ufeff# Rules\n\ntext\n").querySelector("h2")?.textContent).toBe("Rules");
    expect(html("\ufeff---\nname: a\n---\ntext\n").querySelector("th")?.textContent).toBe("name");
    expect(html("\ufeff\ufeffx\n").textContent).toContain("U+FEFF");
  });

  it.each([
    "<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "text <b onclick=alert(1)>b</b>", "<svg><script>alert(1)</script></svg>", "<iframe src=https://example.com></iframe>",
    "![a](https://example.com/a.png)", "![a][b]\n\n[b]: https://example.com/a.png", "<style>*{display:none}</style>", "```html\n<script>alert(1)</script>\n```", "| <img src=x> |\n|---|\n| <script>1</script> |",
    "---\nname: <img src=x>\n---\n<script>1</script>",
  ])("makes no element from %j", (text) => {
    const box = html(text);
    expect(box.querySelectorAll("script, img, svg, iframe, style, b, link, object, form")).toHaveLength(0);
    for (const element of box.querySelectorAll("*")) for (const { name } of element.attributes) expect(name).not.toMatch(/^(on|style$|src)/);
  });

  it.each(["javascript:alert(1)", "JaVaScRiPt:alert(1)", "java\tscript:alert(1)", "&#106;avascript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd", "//example.com", "/settings", "notes.md", `https://${["name", "word"].join(":")}@example.com`])("does not lead to %j", (href) => {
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
  it("writes the named characters that it knows, and leaves every other name as it stands", () => {
    expect(html("&amp;copy; &copy; &COPY; &constructor; &nothing;").textContent!.trim()).toBe("&copy; © © &constructor; &nothing;");
  });
  it("starts a list where the text does", () => {
    for (const [text, start] of [["0. a", "0"], ["1. a", "1"], ["7. a", "7"]]) expect(html(text).querySelector("ol")!.getAttribute("start"), text).toBe(start);
  });

  it("shows a lone carriage return, in the source, and takes a line end of Windows for what it is", () => {
    for (const text of ["one\rtwo", "---\nname: a\n---\none\rtwo", "one\r"]) {
      const box = html(text);
      expect(box.textContent, JSON.stringify(text)).toContain("line endings that a formatted view would hide");
      expect(box.querySelector(".hidden-character"), JSON.stringify(text)).not.toBeNull();
    }
    expect(html("# one\r\n\r\ntwo\r\n").querySelector("h2")!.textContent).toBe("one");
  });

  it("survives a text that is made to go deep", () => {
    for (const text of [">".repeat(5_000), `${"- ".repeat(3_000)}x`, "[".repeat(5_000), "*".repeat(20_000)]) expect(() => html(text)).not.toThrow();
  });
});

describe("a Markdown file that is made to be slow", () => {
  it("shows the whole source instead", () => {
    const text = `# Title\n${"*a_".repeat(5_000)}`;
    const { container } = render(<Markdown>{text}</Markdown>);
    expect(container.textContent).toContain("here is its source");
    expect(container.querySelector("pre")!.textContent).toContain(text);
  });
  it("shows all of a text of the operator, which nobody can download", () => {
    const text = `${"A line of the terms.\n".repeat(25_000)}The end.`;
    const shown = (whole: boolean) => render(<Markdown whole={whole}>{text}</Markdown>).container;
    expect(shown(true).querySelector("pre")!.textContent).toBe(text);
    expect(shown(true).textContent).not.toContain("Download");
    expect(shown(false).textContent).toContain("Download it to see the rest.");
  });
  it("makes no endless row of marks for hidden characters", () => {
    const { container } = render(<Markdown>{"\u200b".repeat(40_000)}</Markdown>);
    expect(container.querySelectorAll("*").length).toBeLessThan(6_000);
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

describe("a visit", () => {
  let off: string | null = null;
  beforeEach(() => { off = null; vi.stubGlobal("localStorage", { getItem: (name: string) => (name === "umami.disabled" ? off : null) }); });
  const count = () => {
    const ask = vi.fn<typeof fetch>(async () => { throw new TypeError("offline"); });
    vi.stubGlobal("fetch", ask);
    render(<Visit endpoint="https://stats.example.org/api/send" website="site" />).rerender(<Visit endpoint="https://stats.example.org/api/send" website="site" />);
    return ask.mock.calls;
  };
  const from = (address: string) => vi.spyOn(document, "referrer", "get").mockReturnValue(address);
  afterEach(() => { vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); });

  it("is one request without what the addresses asked for, and it may fail", () => {
    window.history.replaceState(null, "", "/public?q=secret#part");
    document.title = "Public · Lynx";
    from("https://example.org/a/page?q=secret#part");
    const calls = count();
    expect(calls).toHaveLength(1);
    const [address, { body, ...how }] = calls[0] as [string, RequestInit];
    expect(address).toBe("https://stats.example.org/api/send");
    expect(how).toEqual({ method: "POST", keepalive: true, credentials: "omit", headers: { "Content-Type": "application/json" } });
    expect(JSON.parse(body as string)).toEqual({ type: "event", payload: {
      website: "site", hostname: location.hostname, url: `${location.origin}/public`, title: "Public · Lynx", referrer: "https://example.org/a/page",
      language: navigator.language, screen: `${window.screen.width}x${window.screen.height}`,
    } });
  });

  it("does not tell which own page came before", () => {
    from(`${location.origin}/c/abc/abc`);
    expect(JSON.parse(count()[0][1]!.body as string).payload.referrer).toBe("");
  });

  it("is not counted for somebody who does not want it, as in the tracker of Umami", () => {
    for (const [where, name, wish, times] of [
      [navigator, "doNotTrack", "1", 0], [navigator, "doNotTrack", "yes", 0], [navigator, "msDoNotTrack", "1", 0], [window, "doNotTrack", "1", 0], [window, "doNotTrack", 1, 0],
      [navigator, "doNotTrack", "0", 1], [navigator, "doNotTrack", "unspecified", 1], [navigator, "doNotTrack", null, 1],
    ] as const) {
      Object.defineProperty(where, name, { value: wish, configurable: true });
      expect(count(), `${name} ${wish}`).toHaveLength(times);
      Reflect.deleteProperty(where, name);
    }
    off = "1";
    expect(count()).toHaveLength(0);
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

describe("the head of a file", () => {
  it.each([["", "0 bytes, 0 lines"], ["one", "3 bytes, 1 line"], ["one\n", "4 bytes, 1 line"], ["one\n\n", "5 bytes, 2 lines"]])("of %j says %s", (text, says) => {
    const { container } = render(<FileView files={[file("a.txt", text)]} open="a.txt" source={false} pick={() => {}} />);
    expect(container.querySelector("header .muted")!.textContent).toBe(says);
  });
});

describe("what is new in a version", () => {
  const before = [file("a.md", "one\ntwo\n"), file("run.sh", "x"), file("gone.md")];
  it("tells the changes apart", () => {
    const after = [file("a.md", "one\n2\n"), file("run.sh", "x", true), file("new.md")];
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

describe("the room of a view", () => {
  const big = [["characters", "x".repeat(300_001)], ["lines", "\n".repeat(20_001)], ["hidden characters", "\u200b".repeat(5_001)]] as const;
  it.each(big)("ends the file, the preview and the changes with a note about %s", (_, text) => {
    const views = [<Lines key="l" text={text} label="a.md" />, <Markdown key="m">{text}</Markdown>, <Markdown key="h">{`---\nname: ${text.replaceAll("\n", "\n#")}\n---\n`}</Markdown>, <Changes key="c" kind="skill" publicly before={[]} after={[file("a.md", text)]} />];
    for (const view of views) {
      const html = renderToStaticMarkup(view);
      expect(html.match(/<\w/g)!.length).toBeLessThan(45_000);
      expect(html).toMatch(/a part of the file|not shown here|Download it|not show everything/i);
    }
  });
});
