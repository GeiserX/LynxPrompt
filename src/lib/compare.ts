import { asText, type Kind } from "../../packages/core/src/kinds";
import { byBytes, type FileContent } from "../../packages/core/src/paths";
import { linesOf, reviewOf, type Finding } from "../../packages/core/src/findings";
import { byPath, sameBytes, sameFile } from "./files";

export type Change = { path: string; what: "added" | "deleted" | "changed" | "switched"; before?: FileContent; after?: FileContent };

/** The files that differ between two versions. `switched` is a file of which only the executable mark changed. */
export function changesBetween(before: FileContent[], after: FileContent[]): Change[] {
  const [old, now] = [byPath(before), byPath(after)];
  return [...new Set([...old.keys(), ...now.keys()])].sort(byBytes).flatMap((path): Change[] => {
    const [a, b] = [old.get(path), now.get(path)];
    if (sameFile(a, b)) return [];
    return [{ path, before: a, after: b, what: !a ? "added" : !b ? "deleted" : sameBytes(a.data, b.data) ? "switched" : "changed" }];
  });
}

/** Every finding with the text of its line, so that a line that only moved is not new. */
function factsOf(kind: Kind, files: FileContent[]): { key: string; finding: Finding }[] {
  const lines = new Map(files.map((f) => [f.path, linesOf(asText(f.data) ?? "")]));
  return reviewOf(kind, files, { itemId: null, version: null }).findings.map((finding) => ({
    finding, key: JSON.stringify([finding.path, finding.fact, finding.line === null ? null : lines.get(finding.path)![finding.line - 1]]),
  }));
}

/** What a review of the later version finds that the earlier one did not have. */
export function newFacts(kind: Kind, before: FileContent[], after: FileContent[]): Finding[] {
  const known = new Map<string, number>();
  for (const { key } of factsOf(kind, before)) known.set(key, (known.get(key) ?? 0) + 1);
  return factsOf(kind, after).flatMap(({ key, finding }) => {
    const left = known.get(key) ?? 0;
    known.set(key, left - 1);
    return left > 0 ? [] : [finding];
  });
}
