import { createHash } from "node:crypto";
import { parseDocument } from "yaml";
import { asText, frontmatter, isJunk, mayInstall, pathRule, type FileContent } from "../../core/src";
import type { Item } from "./api";
import { sha256 } from "./files";
import { Problem } from "./problem";
import { line } from "./text";
import { withLocal, type Entry } from "./tracking";

// The tracking file of 4.x, and the way from one of its entries to a link of
// version 5. The old file is only read.

export const OLD_TRACKING = ".lynxprompt/blueprints.yml";
export type OldEntry = { id: string; file: string; checksum: string; localChecksum?: string; variables: boolean };

export function readOldTracking(text: string): OldEntry[] {
  const stop = () => new Problem("tracking", line`${OLD_TRACKING} of version 4 cannot be read. Nothing was changed. Repair it, or move it away when nothing in it is needed.`);
  const doc = parseDocument(text, { logLevel: "error", prettyErrors: false });
  if (doc.errors.length) throw stop();
  let value: any;
  try {
    value = doc.toJS({ maxAliasCount: 0 });
  } catch {
    throw stop();
  }
  if (value === null || value === undefined) return [];
  if (typeof value !== "object" || !Array.isArray(value.blueprints ?? [])) throw stop();
  return (value.blueprints ?? []).map((v: any) => {
    if (typeof v !== "object" || v === null || typeof v.id !== "string" || typeof v.file !== "string") throw stop();
    const variables = typeof v.variables === "object" && v.variables !== null && Object.keys(v.variables).length > 0;
    return { id: v.id, file: v.file, checksum: String(v.checksum ?? ""), ...(typeof v.localChecksum === "string" && { localChecksum: v.localChecksum }), variables };
  });
}

/** The short digest of 4.x. */
export const oldChecksum = (text: string): string => createHash("sha256").update(text.replace(/\r\n?/g, "\n").trim()).digest("hex").slice(0, 16);

/** The first line of the table that needs no answer of the server. */
export function beforeAsking(entry: OldEntry): "ignored" | "retired" | null {
  if (pathRule(entry.file) !== null || isJunk(entry.file)) return "ignored";
  return entry.id.startsWith("sys_") ? "retired" : null;
}
export const newIdOf = (oldId: string): string => oldId.replace(/^(bp_|usr_)/, "");

/** The name in SKILL.md, as a YAML parser reads it. */
export function skillName(files: FileContent[]): string | undefined {
  const text = asText(files.find((f) => f.path === "SKILL.md")?.data ?? new Uint8Array());
  const head = text === null ? null : (frontmatter(text) as { name?: unknown } | null);
  return typeof head?.name === "string" ? head.name : undefined;
}

export type Outcome = "ignored" | "retired" | "gone" | "no_place" | "settle" | "missing" | "place" | "same" | "pull" | "choose" | "push";
export type Moved = { outcome: Outcome; link: Entry | null; target?: string };

/**
 * One entry of 4.x against the disk and the server. The lines stand in the
 * order of the table in tracking.md, and the first that fits decides.
 */
export function moveOf(
  entry: OldEntry, disk: Uint8Array | null, server: { item: Item; files: FileContent[] } | null,
  more: { conflictFile?: boolean; linked?: Entry; linkedDisk?: Uint8Array | null } = {}
): Moved {
  const none = (outcome: Outcome, target?: string): Moved => ({ outcome, link: null, ...(target !== undefined && { target }) });
  const early = beforeAsking(entry);
  if (early) return none(early);
  if (!server) return none("gone");
  const { item, files } = server;
  const skill = item.kind === "skill" ? skillName(files) : undefined;
  if (!mayInstall("project", item.kind, entry.file, skill) || (item.kind === "skill" && !entry.file.endsWith("/SKILL.md"))) return none("no_place");
  const target = item.kind === "skill" ? entry.file.slice(0, -"/SKILL.md".length) : entry.file;
  if (more.conflictFile) return none("settle", target);
  if (disk === null) return none("missing", target);
  const { linked } = more;
  if (linked) {
    const first = linked.files.length === 1 && more.linkedDisk && sha256(more.linkedDisk) === (linked.files[0].local ?? linked.files[0].sha256);
    if (!first || linked.filled || entry.variables || !Buffer.from(more.linkedDisk!).equals(disk)) return none("choose", target);
    return { outcome: "place", target, link: { ...linked, targets: [...linked.targets, target], unconfirmed: true } };
  }

  const main = item.kind === "skill" ? "SKILL.md" : files[0].path;
  const [here, there] = [asText(disk), asText(files.find((f) => f.path === main)!.data)];
  if (here === null || there === null) return none("choose", target);
  const asLeft = oldChecksum(here) === (entry.localChecksum ?? entry.checksum);
  // An old link knows one file. When the item has more now, the server has something new
  const serverAsLeft = files.length === 1 && oldChecksum(there) === entry.checksum;
  const link = (local?: string): Entry => ({
    id: item.id, kind: item.kind, version: item.version, collectionId: item.collectionId, updatedAt: item.updatedAt, targets: [target],
    files: item.files.map((f) => withLocal(f, f.path === main ? local : undefined)), unconfirmed: true, ...(entry.variables && { filled: true as const }),
  });
  if (entry.variables ? asLeft && serverAsLeft : files.length === 1 && oldChecksum(here) === oldChecksum(there)) return { outcome: "same", target, link: link(sha256(disk)) };
  if (asLeft) return none("pull", target);
  if (entry.variables) return none("choose", target);
  return serverAsLeft ? { outcome: "push", target, link: link() } : none("choose", target);
}
