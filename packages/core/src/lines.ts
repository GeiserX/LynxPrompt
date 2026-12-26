export type Step = "same" | "add" | "del";

/** Above this many changed lines the search takes too long, and nobody reads the result. */
const MOST_EDITS = 2_000;

/** The shortest way from `a` to `b` (Myers, "An O(ND) Difference Algorithm"), or null when it needs more than MOST_EDITS. Between two equal lines the deleted ones come first. */
export function steps(a: string[], b: string[]): Step[] | null {
  const most = Math.min(a.length + b.length, MOST_EDITS);
  const trace: Int32Array[] = [];
  const v = new Int32Array(2 * most + 3);
  const mid = most + 1;
  for (let d = 0; d <= most; d++) {
    // Only the part that the way back reads is kept
    trace.push(v.slice(mid - d - 1, mid + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[mid + k - 1] < v[mid + k + 1]) ? v[mid + k + 1] : v[mid + k - 1] + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      v[mid + k] = x;
      if (x < a.length || x - k < b.length) continue;
      // Back from the end, one edit at a time
      const out: Step[] = [];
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
