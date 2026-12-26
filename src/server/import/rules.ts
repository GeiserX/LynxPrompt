import { createHmac } from "node:crypto";
import rules from "../../../spec/migration/rules.json";
import typesSpec from "../../../spec/migration/types.json";
import { frontmatter, isJunk, kindRule, mayInstall, pathRule, type Kind } from "../../../packages/core/src";
import { publicPathBefore } from "./public-path";

// The rules of spec/migration/ that need no database.

export type StopCode = keyof typeof rules.stops;

/** The import does not go on. Names rows by id and never shows what is in them. */
export class ImportStop extends Error {
  constructor(readonly code: StopCode, message: string, readonly ids: string[] = []) {
    super(message);
    this.name = "ImportStop";
  }
}

export type OldType = keyof typeof typesSpec.types;
type TypeRule = { kind: Kind; public: string; file: string | null; ext?: string };
export const TYPES = typesSpec.types as Record<OldType, TypeRule>;

/** The id of a row that 4.x did not have: the same in every run with the same data key. */
export const importId = (key: Buffer, what: keyof typeof rules.ids.what, source: string) =>
  createHmac("sha256", key).update(`lynxprompt import 1:${what}:${source}`).digest("hex").slice(0, 32);

export type OldVersion = { id: string; version: number; content: string };

/** The number that is current after the import, and whether the current text is added under it. */
export function repairVersions(itemId: string, pointer: number, text: string, stored: OldVersion[]): { current: number; added: boolean } {
  const numbers = stored.map((v) => v.version);
  if ([pointer, ...numbers].some((n) => n < 1 || n > rules.versions.highestNumber) || new Set(numbers).size !== numbers.length) {
    throw new ImportStop("version_number", "A version number is out of range or used twice.", [itemId]);
  }
  const highest = numbers.reduce((a, b) => Math.max(a, b), 0);
  if (stored.find((v) => v.version === highest)?.content === text) return { current: highest, added: false };
  return { current: Math.max(pointer, highest + 1), added: true };
}

/** All dates here have one form, so they sort as text. */
export const latest = (dates: string[]) => [...dates].sort().at(-1)!;

export type ImportedFile = { kind: Kind; file: string; folder: string | null; fits: boolean };

/** What an old blueprint becomes. Decided from the old path and the current text only. */
export function importedFile(type: OldType, text: string, oldPath: string | null, itemId: string): ImportedFile {
  const rule = TYPES[type];
  const clean = (path: string) => pathRule(path) === null && !isJunk(path);
  const path = oldPath || null;
  const safe = path !== null && clean(path);
  const cut = path?.lastIndexOf("/") ?? -1;
  const last = path?.slice(cut + 1) ?? "";
  const folder = safe ? path.slice(0, Math.max(cut, 0)) : null;
  const breaks = (kind: Kind, name: string) => kindRule(kind, [{ path: name, data: Buffer.from(text, "utf8"), executable: false }]) !== null;

  const fitsKind = {
    instructions: () => true,
    skill: () => !breaks("skill", "SKILL.md"),
    agent: () => (path === null ? typeof (frontmatter(text) as { name?: unknown } | null)?.name === "string" : last.endsWith(".md")),
    mcp: () => path !== null && mayInstall("project", "mcp", path) && !breaks("mcp", last),
  };
  if ((path === null || safe) && fitsKind[rule.kind]()) {
    if (rule.kind === "skill") return { kind: "skill", file: "SKILL.md", folder: null, fits: true };
    return { kind: rule.kind, file: safe ? last : (rule.file ?? itemId + rule.ext), folder, fits: true };
  }

  const kept = (file: string, place: string | null): ImportedFile => ({ kind: "instructions", file, folder: place, fits: false });
  const nameless = kept(`${itemId}.txt`, null);
  if (path === null) return rule.file ? kept(rule.file, null) : nameless;
  // The install list has a group for a Codex agent file at its own place
  if (rule.kind === "agent" && /^\.codex\/agents\/[^/]+\.toml$/.test(path) && mayInstall("project", "instructions", path)) return kept(last, folder);
  // Any other name must be one that no client installs
  const installs = [last, path].some((p) => mayInstall("project", "instructions", p));
  return clean(last) && !installs ? kept(last, folder) : nameless;
}

type OldVisibility = { visibility: string; isPublic: boolean; teamId: string | null; type: OldType };

/** Whether an item could stay public if its file name was public before. */
export const mayStayPublic = (item: OldVisibility, fits: boolean) =>
  item.visibility === "PUBLIC" && item.isPublic && item.teamId === null && TYPES[item.type].public === "may stay" && fits;

/** Whether 4.x showed this file name to everyone. */
export function nameWasPublic(type: OldType, oldPath: string | null, file: string, itemId: string): boolean {
  const shown = publicPathBefore(oldPath);
  if (shown !== null) return shown.slice(shown.lastIndexOf("/") + 1) === file;
  return file === (TYPES[type].file ?? itemId + TYPES[type].ext);
}

export type OldLogin = { id: string; apiTokenId: string | null; userId: string | null; waiting: boolean };

/** The tokens that nobody may have received, and the login rows without a token to find. */
export function handoffs(logins: OldLogin[], tokens: { id: string; userId: string }[]): { revoked: Set<string>; missing: string[] } {
  const revoked = new Set<string>();
  const missing: string[] = [];
  for (const login of logins.filter((l) => l.waiting)) {
    const token = tokens.find((t) => t.id === login.apiTokenId);
    if (token && token.userId !== login.userId) throw new ImportStop("handoff_owner_mismatch", "A CLI login names a token of another account.", [login.id]);
    if (token) revoked.add(token.id);
    else missing.push(login.id);
  }
  return { revoked, missing };
}

/** The new addresses, in the same order. Null where nothing is left, and where several accounts would have the same one. */
export function newAddresses(old: (string | null)[]): (string | null)[] {
  const tidy = old.map((a) => a?.trim().toLowerCase() || null);
  const times = new Map<string | null, number>();
  for (const a of tidy) times.set(a, (times.get(a) ?? 0) + 1);
  return tidy.map((a) => (times.get(a) === 1 ? a : null));
}

export type SignInConfig = { mail: boolean; providers: string[]; sso?: boolean };
/** `blank` is an address of spaces: 4.x had one, and no mail reaches it. */
export type SignInAccount = { mail: "unique" | "shared" | "blank" | null; providers: string[] };

export function signInResult(account: SignInAccount, source: SignInConfig, target: SignInConfig): "ok" | "lost" | "unreachable_before" {
  const linked = (config: SignInConfig) => account.providers.some((p) => config.providers.includes(p));
  const before = linked(source) || (account.mail !== null && (source.mail || source.sso === true));
  if (!before) return "unreachable_before";
  return linked(target) || (account.mail === "unique" && target.mail) ? "ok" : "lost";
}

export const acceptsLost = (lost: number, accepted: number | null) => (accepted ?? 0) === lost;
