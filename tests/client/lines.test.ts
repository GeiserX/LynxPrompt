// @vitest-environment node
import { describe, expect, it } from "vitest";
import { diffLines, type Hunk } from "../../packages/client/src/lines";

/** What `patch` does: the text before and the hunks give the text after. */
function apply(before: string[], hunks: Hunk[]): string[] {
  const out: string[] = [];
  let at = 0;
  for (const { from, to, lines } of hunks) {
    out.push(...before.slice(at, from - 1));
    at = from - 1;
    expect(to).toBe(out.length + 1);
    for (const { sign, text } of lines) {
      if (sign !== "+") expect(before[at++]).toBe(text);
      if (sign !== "-") out.push(text);
    }
  }
  return [...out, ...before.slice(at)];
}
/** The length of the longest common part, counted the slow and plain way. */
function common(a: string[], b: string[]): number {
  const row = new Array(b.length + 1).fill(0);
  for (const x of a) for (let j = 1, corner = 0; j <= b.length; j++) [corner, row[j]] = [row[j], x === b[j - 1] ? corner + 1 : Math.max(row[j], row[j - 1])];
  return row[b.length];
}

describe("the difference of two texts", () => {
  it("leads from one text to the other, with as few lines as possible", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const text = () => Array.from({ length: random(30) }, () => "abcde"[random(5)]);
    for (let i = 0; i < 2000; i++) {
      const [a, b] = [text(), text()];
      const hunks = diffLines(a.map((l) => `${l}\n`).join(""), b.map((l) => `${l}\n`).join(""))!;
      expect(apply(a, hunks)).toEqual(b);
      expect(hunks.flatMap((h) => h.lines).filter((l) => l.sign !== " ").length).toBe(a.length + b.length - 2 * common(a, b));
    }
  });

  it("shows three lines around a change, and joins changes that are near", () => {
    const text = (...changed: number[]) => Array.from({ length: 40 }, (_, i) => (changed.includes(i) ? `new ${i}` : `line ${i}`)).join("\n");
    const [first, second] = diffLines(text(), text(10, 14, 30))!;
    expect([first.from, first.lines.length, second.from, second.lines.length]).toEqual([8, 13, 28, 8]);
    expect(diffLines(text(), text())).toEqual([]);
  });

  it("shows that only the end of the last line changed", () => {
    expect(diffLines("a\nb\n", "a\nb")).toEqual([{ from: 1, to: 1, lines: [{ sign: " ", text: "a" }, { sign: "-", text: "b" }, { sign: "+", text: "b", noNewline: true }] }]);
    expect(diffLines("", "\n")).toEqual([{ from: 1, to: 1, lines: [{ sign: "+", text: "" }] }]);
    expect(diffLines("a", "a")).toEqual([]);
  });

  it("gives up on texts that have nothing in common, quickly", () => {
    const text = (sign: string) => Array.from({ length: 20_000 }, (_, i) => `${sign}${i}`).join("\n");
    const start = performance.now();
    expect(diffLines(text("a"), text("b"))).toBeNull();
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
