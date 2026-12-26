import { steps, type Step } from "../../packages/core/src/lines";

// Lines that differ between two texts, for a page.

export type Line = { type: Step; text: string; old?: number; new?: number };
export type Hunk = Line[];
export type Diff = {
  hunks: Hunk[]; added: number; removed: number;
  /** Lines with the same text and another end: `\n` here, `\r\n` there. */
  ends: number;
  /** Which side has no line end after its last line, when only one has none. */
  open: "old" | "new" | null;
};

const CONTEXT = 3;

/** Lines without their ends, which `diff` compares apart from the text. */
const linesOf = (text: string) => (text === "" ? [] : text.replace(/\n$/, "").split("\n").map((line, i, all) => (line.endsWith("\r") && (i < all.length - 1 || text.endsWith("\n")) ? line.slice(0, -1) : line)));
const windowsLines = (text: string) => text.replace(/\n$/, "").split("\n").map((line) => line.endsWith("\r"));

export function diff(before: string, after: string): Diff {
  const [a, b] = [linesOf(before), linesOf(after)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const [midA, midB] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  const found = steps(midA, midB);
  const all: Step[] = [
    ...Array<"same">(start).fill("same"), ...(found ?? [...midA.map(() => "del" as const), ...midB.map(() => "add" as const)]), ...Array<"same">(end).fill("same"),
  ];
  let [i, j] = [0, 0];
  const [endsA, endsB] = [windowsLines(before), windowsLines(after)];
  let ends = 0;
  const lines = all.map((type): Line =>
    type === "same" ? (ends += Number(endsA[i] !== endsB[j]), { type, text: b[j], old: ++i, new: ++j }) : type === "del" ? { type, text: a[i], old: ++i } : { type, text: b[j], new: ++j }
  );

  const hunks: Hunk[] = [];
  let last = -1;
  lines.forEach((line, at) => {
    if (line.type === "same") return;
    const from = Math.max(at - CONTEXT, last + 1);
    if (!hunks.length || from > last + 1 || last < 0) hunks.push([]);
    const hunk = hunks.at(-1)!;
    for (let n = from; n <= at; n++) hunk.push(lines[n]);
    last = at;
    // The lines after it, unless another change comes first
    for (let n = at + 1; n <= at + CONTEXT && n < lines.length && lines[n].type === "same"; n++) { hunk.push(lines[n]); last = n; }
  });
  const [endA, endB] = [before, after].map((text) => text === "" || text.endsWith("\n"));
  return { hunks, ends, open: endA === endB ? null : endA ? "new" : "old", added: all.filter((t) => t === "add").length, removed: all.filter((t) => t === "del").length };
}
