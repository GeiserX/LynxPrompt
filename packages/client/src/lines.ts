// The difference of two texts, line by line.

/** `noNewline`: the text ends with this line and not with a line end after it. */
export type DiffLine = { sign: " " | "-" | "+"; text: string; noNewline?: true };
export type Hunk = { from: number; to: number; lines: DiffLine[] };

/** Above this many changed lines the search for the smallest difference takes too long, and nobody reads it. */
const MOST = 2000;

/** The pairs of equal lines of the shortest edit (Myers). Null when more than `MOST` lines differ. */
function pairs(a: string[], b: string[]): [number, number][] | null {
  const most = Math.min(MOST, a.length + b.length);
  const v = new Int32Array(2 * most + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= most; d++) {
    // Only the part that the way back reads is kept
    trace.push(v.slice(most - d, most + d + 3));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[most + k] < v[most + k + 2]) ? v[most + k + 2] : v[most + k] + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      v[most + k + 1] = x;
      if (x < a.length || x - k < b.length) continue;
      const out: [number, number][] = [];
      let [i, j] = [a.length, b.length];
      for (let e = d; i > 0 || j > 0; e--) {
        const row = trace[e];
        const at = (q: number) => row[q + e + 1];
        const line = i - j;
        const before = e === 0 ? 0 : line === -e || (line !== e && at(line - 1) < at(line + 1)) ? line + 1 : line - 1;
        const px = e === 0 ? 0 : at(before);
        const py = e === 0 ? 0 : px - before;
        while (i > px && j > py && i > 0 && j > 0 && a[i - 1] === b[j - 1]) out.push([--i, --j]);
        [i, j] = [px, py];
        if (e === 0) break;
      }
      return out.reverse();
    }
  }
  return null;
}

/** The changed places with three lines around each. Null when the texts differ too much to show. */
export function diffLines(before: string, after: string): Hunk[] | null {
  // Each line with its end, so a last line without one is another line
  const split = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const [a, b] = [split(before), split(after)];
  const same = pairs(a, b);
  if (!same) return null;
  const all: { sign: " " | "-" | "+"; text: string; i: number; j: number }[] = [];
  let [i, j] = [0, 0];
  for (const [x, y] of [...same, [a.length, b.length] as [number, number]]) {
    while (i < x) all.push({ sign: "-", text: a[i], i: i++, j });
    while (j < y) all.push({ sign: "+", text: b[j], i, j: j++ });
    if (x < a.length || y < b.length) if (x < a.length && y < b.length) all.push({ sign: " ", text: a[x], i: i++, j: j++ });
  }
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
