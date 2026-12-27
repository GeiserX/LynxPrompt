import { steps } from "../../core/src";

// The difference of two texts, line by line.

/** `noNewline`: the text ends with this line and not with a line end after it. */
export type DiffLine = { sign: " " | "-" | "+"; text: string; noNewline?: true };
export type Hunk = { from: number; to: number; lines: DiffLine[] };

/** The changed places with three lines around each. Null when the texts differ too much to show. */
export function diffLines(before: string, after: string): Hunk[] | null {
  // Each line with its end, so a last line without one is another line
  const split = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const [a, b] = [split(before), split(after)];
  const found = steps(a, b);
  if (!found) return null;
  let [i, j] = [0, 0];
  const all = found.map((step) =>
    step === "same" ? { sign: " " as const, text: a[i], i: i++, j: j++ } : step === "del" ? { sign: "-" as const, text: a[i], i: i++, j } : { sign: "+" as const, text: b[j], i, j: j++ });
  const hunks: Hunk[] = [];
  let end = -1;
  all.forEach(({ sign }, at) => {
    if (sign === " ") return;
    const start = Math.max(at - 3, end);
    if (start > end || !hunks.length) hunks.push({ from: all[Math.max(start, 0)].i + 1, to: all[Math.max(start, 0)].j + 1, lines: [] });
    for (let n = Math.max(start, 0); n < Math.min(at + 4, all.length); n++) if (n >= end) {
      hunks.at(-1)!.lines.push({ sign: all[n].sign, text: all[n].text.replace(/\n$/, ""), ...(!all[n].text.endsWith("\n") && { noNewline: true as const }) });
      end = n + 1;
    }
  });
  return hunks;
}
