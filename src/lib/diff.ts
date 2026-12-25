// Lines that differ between two texts (Myers, "An O(ND) Difference Algorithm").

export type Line = { type: "same" | "add" | "del"; text: string; old?: number; new?: number };
export type Hunk = Line[];
export type Diff = {
  hunks: Hunk[]; added: number; removed: number;
  /** The texts differ too much to compare line by line. */
  whole: boolean;
  /** Lines with the same text and another end: `\n` here, `\r\n` there. */
  ends: number;
  /** Which side has no line end after its last line, when only one has none. */
  open: "old" | "new" | null;
};

const MOST_EDITS = 2_000;
const CONTEXT = 3;

/** Lines without their ends, which `diff` compares apart from the text. */
const linesOf = (text: string) => (text === "" ? [] : text.replace(/\n$/, "").split("\n").map((line, i, all) => (line.endsWith("\r") && (i < all.length - 1 || text.endsWith("\n")) ? line.slice(0, -1) : line)));
const windowsLines = (text: string) => text.replace(/\n$/, "").split("\n").map((line) => line.endsWith("\r"));

/** The steps from `a` to `b`, or null when more than MOST_EDITS are needed. */
function steps(a: string[], b: string[]): Line["type"][] | null {
  const most = Math.min(a.length + b.length, MOST_EDITS);
  const trace: Int32Array[] = [];
  const v = new Int32Array(2 * most + 3);
  const mid = most + 1;
  for (let d = 0; d <= most; d++) {
    trace.push(v.slice(mid - d - 1, mid + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[mid + k - 1] < v[mid + k + 1]) ? v[mid + k + 1] : v[mid + k - 1] + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      v[mid + k] = x;
      if (x < a.length || x - k < b.length) continue;
      // Back from the end, one edit at a time
      const out: Line["type"][] = [];
      let y = x - k;
      for (let e = d; e > 0; e--) {
        const before = trace[e];
        const at = (kk: number) => before[kk + e + 1];
        const kk = x - y;
        const down = kk === -e || (kk !== e && at(kk - 1) < at(kk + 1));
        const from = down ? at(kk + 1) : at(kk - 1);
        const start = down ? from : from + 1;
        for (; x > start; x--, y--) out.push("same");
        out.push(down ? "add" : "del");
        x = from;
        y = down ? from - (kk + 1) : from - (kk - 1);
      }
      for (; x > 0; x--) out.push("same");
      return out.reverse();
    }
  }
  return null;
}

export function diff(before: string, after: string): Diff {
  const [a, b] = [linesOf(before), linesOf(after)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const [midA, midB] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  const found = steps(midA, midB);
  const all: Line["type"][] = [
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
  return { hunks, ends, open: endA === endB ? null : endA ? "new" : "old", added: all.filter((t) => t === "add").length, removed: all.filter((t) => t === "del").length, whole: found === null };
}
