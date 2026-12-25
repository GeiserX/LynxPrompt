import rules from "../../../spec/migration/rules.json";
import { frontmatter, LIMITS, mayInstall, pathKey, type Limit } from "../../../packages/core/src";
import type { ImportSettings } from "./settings";
import { goesTo, TABLES, TABLE_NAMES, type OldTable, type Row, type Source } from "./source";
import {
  acceptsLost, handoffs, importedFile, importId, ImportStop, latest, mayStayPublic, nameWasPublic, newAddresses, repairVersions, signInResult,
  type OldType, type OldVersion,
} from "./rules";

export type NewRow = Record<string, unknown> & { id: string };
/** A version before it is packed and sealed: one file, by its text. `size` is in bytes. */
export type NewVersion = { id: string; itemId: string; number: number; size: number; note: string | null; createdAt: string; path: string; text: string };

const COUNTS = Object.keys(rules.report).filter((k) => k !== "about") as Exclude<keyof typeof rules.report, "about">[];
type Count = (typeof COUNTS)[number] | "passkey_accounts";

/** The whole result, before anything is written. The sealed columns are still plain. */
export type Plan = {
  rows: { User: NewRow[]; Account: NewRow[]; Collection: NewRow[]; Item: NewRow[]; ApiToken: NewRow[] };
  versions: NewVersion[];
  /** `<Table>.jsonl` by its name, per account and for the operator. */
  owners: Map<string, Record<string, string>>;
  operator: Record<string, string>;
  /** Counts only: this enters the database. */
  report: { rows: Partial<Record<OldTable, number>> } & Record<Count, number>;
  /** The ids behind every count. They stay with the operator. */
  ids: Record<Count, string[]>;
};

type PlanSettings = Pick<ImportSettings, "cutoverAt" | "signIn" | "acceptedLost">;

/** The rows of a table as the lines of one export file. */
function lines(source: Source, table: OldTable, place: string, rows: Row[]): string {
  const columns = goesTo(table, place);
  const json = source.json[table] ?? [];
  const shown = (row: Row, c: string) => (json.includes(c) && row[c] !== null ? { jsonText: row[c] } : row[c]);
  return rows.map((row) => `${JSON.stringify(Object.fromEntries(columns.map((c) => [c, shown(row, c)])))}\n`).join("");
}

function groupBy<T>(list: T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of list) {
    const group = out.get(key(item));
    if (group) group.push(item);
    else out.set(key(item), [item]);
  }
  return out;
}

export function makePlan(source: Source, dataKey: Buffer, settings: PlanSettings): Plan {
  const { cutoverAt } = settings;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the columns were checked against tables.json
  const old = (table: OldTable) => (source.rows[table] ?? []) as any[];
  const id = (what: "personal" | "public" | "version", from: string) => importId(dataKey, what, from);
  const found = Object.fromEntries([...COUNTS, "passkey_accounts"].map((c) => [c, new Set<string>()])) as Record<Count, Set<string>>;
  const count = (what: Count, yes: boolean, rowId: string) => { if (yes) found[what].add(rowId); };

  // Every row that belongs to somebody has that somebody
  const users = new Set(old("User").map((u) => u.id));
  const owned = (table: string, key: string) => new Map(old(table as OldTable).map((r) => [r.id, r[key]]));
  const [templateOwner, projectOwner] = [owned("UserTemplate", "userId"), owned("Project", "userId")];
  const ownerOf = (table: OldTable, row: Record<string, string>): string =>
    ({ User: row.id, UserTemplateVersion: templateOwner.get(row.templateId), GeneratedFile: projectOwner.get(row.projectId) })[table as string] ?? row.userId;
  for (const table of TABLE_NAMES.filter((t) => TABLES[t].end === "copied" || goesTo(t, "owner export").length)) {
    const lonely = old(table).filter((row) => !users.has(ownerOf(table, row))).map((row) => row.id);
    if (lonely.length) throw new ImportStop("missing_owner", `${table} has rows whose account, item or project does not exist.`, lonely);
  }

  // Tokens and sign-in
  const waiting = handoffs(old("CliSession"), old("ApiToken"));
  waiting.revoked.forEach((t) => count("handoff_unresolved", true, t));
  waiting.missing.forEach((l) => count("handoff_token_missing", true, l));
  old("Authenticator").forEach((a) => count("passkey_accounts", true, a.userId));
  const addresses = newAddresses(old("User").map((u) => u.email));
  const accounts = groupBy(old("Account"), (a) => a.userId);
  old("User").forEach((u, i) => {
    const mail = u.email === null ? null : addresses[i] !== null ? "unique" : u.email.trim() ? "shared" : "blank";
    count("address_shared", mail === "shared", u.id);
    const result = signInResult({ mail, providers: (accounts.get(u.id) ?? []).map((a) => a.provider) }, settings.signIn.source, settings.signIn.target);
    count("sign_in_lost", result === "lost", u.id);
    count("unreachable_before", result === "unreachable_before", u.id);
  });
  const lost = [...found.sign_in_lost];
  if (!acceptsLost(lost.length, settings.acceptedLost)) {
    throw new ImportStop("sign_in_lost", `${lost.length} accounts would lose their only way to sign in. The accepted number is ${settings.acceptedLost ?? "not given"}.`, lost);
  }

  // Items and their versions
  const stored = groupBy(old("UserTemplateVersion"), (v) => v.templateId);
  const hierarchyOwner = owned("Hierarchy", "userId");
  const publicOwners = new Set<string>();
  const items: NewRow[] = [];
  const versions: NewVersion[] = [];
  const places: { id: string; place: string }[] = [];
  for (const t of old("UserTemplate")) {
    const type = t.type as OldType;
    const { kind, file, folder, fits } = importedFile(type, t.content, t.repositoryPath, t.id);
    const wasShown = nameWasPublic(type, t.repositoryPath, file, t.id);
    const isPublic = mayStayPublic(t, fits) && wasShown;
    if (isPublic) publicOwners.add(t.userId);
    count("kind_not_kept", !fits, t.id);
    count("public_path_changed", mayStayPublic(t, fits) && !wasShown, t.id);

    const rows = stored.get(t.id) ?? [];
    const { current, added } = repairVersions(t.id, t.currentVersion, t.content, rows as OldVersion[]);
    count("version_added", added, t.id);
    count("pointer_differs", t.currentVersion !== current, t.id);
    const mine: NewVersion[] = rows.map((v) => ({ id: v.id, itemId: t.id, number: v.version, size: Buffer.byteLength(v.content), note: v.changelog, createdAt: v.createdAt, path: file, text: v.content }));
    if (added) {
      const createdAt = latest([t.updatedAt, ...rows.map((v) => v.createdAt)]);
      mine.push({ id: id("version", `${t.id}:${current}`), itemId: t.id, number: current, size: Buffer.byteLength(t.content), note: null, createdAt, path: file, text: t.content });
    }
    for (const v of mine) versions.push(v);

    const home = hierarchyOwner.get(t.hierarchyId) === t.userId ? t.hierarchyId : id("personal", t.userId);
    const collectionId = isPublic ? id("public", t.userId) : home;
    const taken = (place: string) => places.push({ id: t.id, place: JSON.stringify([collectionId, pathKey(place)]) });
    if (kind === "skill") taken(`.agents/skills/${(frontmatter(t.content) as { name: string }).name}/SKILL.md`);
    else if (folder !== null) {
      const place = folder ? `${folder}/${file}` : file;
      taken(place);
      count("place_not_allowed", !mayInstall("project", kind, place), t.id);
    }
    items.push({
      id: t.id, collectionId, kind, name: t.name, description: t.description,
      currentVersion: current, repositoryPath: folder, createdAt: t.createdAt, updatedAt: t.updatedAt,
    });
  }
  for (const same of groupBy(places, (p) => p.place).values()) same.forEach((p) => count("place_shared", same.length > 1, p.id));

  // Collections
  const { names } = rules.collections;
  const own = (what: "personal" | "public", userId: string, createdAt: string, updatedAt: string): NewRow => ({
    id: id(what, userId), userId, name: names[what], description: null, visibility: what === "public" ? "public" : "private",
    isPersonal: what === "personal", repositoryRoot: null, createdAt, updatedAt,
  });
  const collections = [
    ...old("User").map((u) => own("personal", u.id, u.createdAt, u.updatedAt)),
    ...old("Hierarchy").map((h): NewRow => ({
      id: h.id, userId: h.userId, name: h.name, description: h.description, visibility: "private",
      isPersonal: false, repositoryRoot: h.repositoryRoot, createdAt: h.createdAt, updatedAt: h.updatedAt,
    })),
    ...[...publicOwners].map((u) => own("public", u, cutoverAt, cutoverAt)),
  ];
  old("Hierarchy").forEach((h) => count("root_as_name", h.name === h.repositoryRoot, h.id));

  const plan: Omit<Plan, "report" | "ids"> = {
    rows: {
      User: old("User").map((u, i) => ({
        id: u.id, name: u.name, email: addresses[i], emailVerified: addresses[i] === null ? null : u.emailVerified,
        role: rules.roles[u.role as keyof typeof rules.roles], canPublish: publicOwners.has(u.id),
        termsAcceptedAt: u.termsAcceptedAt, termsVersion: u.termsVersion, privacyAcceptedAt: u.privacyAcceptedAt, privacyVersion: u.privacyVersion,
        lastLoginAt: u.lastLoginAt, createdAt: u.createdAt, updatedAt: u.updatedAt,
      })),
      Account: old("Account").map((a) => ({
        id: a.id, userId: a.userId, type: a.type, provider: a.provider, providerAccountId: a.providerAccountId,
        providerEmail: a.providerEmail, providerUsername: a.providerUsername,
      })),
      Collection: collections,
      Item: items,
      ApiToken: old("ApiToken").map((t) => {
        const role: { role: string; revoked?: boolean } = rules.tokens.roles[t.role as keyof typeof rules.tokens.roles];
        return {
          id: t.id, userId: t.userId, name: t.name, tokenHash: t.tokenHash, lastFour: t.lastFourChars, role: role.role, scope: "all", collectionId: null,
          createdAt: t.createdAt, expiresAt: t.expiresAt, lastUsedAt: t.lastUsedAt,
          revokedAt: t.revokedAt ?? (role.revoked || waiting.revoked.has(t.id) ? cutoverAt : null),
        };
      }),
    },
    versions,
    owners: new Map(old("User").map((u) => [u.id, {}])),
    operator: {},
  };

  // Exports: every table that has something for this place, also when it has no row
  for (const table of TABLE_NAMES.filter((t) => source.rows[t])) {
    if (goesTo(table, "owner export").length) {
      const groups = groupBy(source.rows[table]!, (row) => ownerOf(table, row as unknown as Record<string, string>));
      for (const [user, files] of plan.owners) files[`${table}.jsonl`] = lines(source, table, "owner export", groups.get(user) ?? []);
    }
    if (goesTo(table, "operator export").length) plan.operator[`${table}.jsonl`] = lines(source, table, "operator export", source.rows[table]!);
  }

  for (const t of old("UserTemplate")) {
    const path: string = t.repositoryPath ?? "";
    count("above_limit", Buffer.byteLength(path) > LIMITS.pathBytes || path.split("/").some((s) => Buffer.byteLength(s) > LIMITS.pathSegmentBytes), t.id);
  }
  countLimits(plan, cutoverAt, (rowId) => count("above_limit", true, rowId));
  const ids = Object.fromEntries(Object.entries(found).map(([k, set]) => [k, [...set].sort()])) as Plan["ids"];
  const totals = Object.fromEntries(Object.entries(ids).map(([k, list]) => [k, list.length])) as Record<Count, number>;
  return { ...plan, ids, report: { rows: source.counts, ...totals } };
}

/** Names every row with a name, text, note or count above a limit. Nothing is cut. */
function countLimits({ rows, versions }: Pick<Plan, "rows" | "versions">, cutoverAt: string, above: (rowId: string) => void): void {
  const over = (limit: Limit, value: number, rowId: string) => { if (value > LIMITS[limit]) above(rowId); };
  const characters = (text: unknown) => (typeof text === "string" ? [...text].length : 0);
  for (const row of Object.values(rows).flat()) {
    over("nameCharacters", characters(row.name), row.id);
    over("descriptionCharacters", characters(row.description), row.id);
  }
  const owner = new Map(rows.Collection.map((c) => [c.id, c.userId as string]));
  const itemOwner = new Map(rows.Item.map((i) => [i.id, owner.get(i.collectionId as string)!]));
  const bytes = new Map<string, number>();
  for (const v of versions) {
    const { size } = v;
    over("noteCharacters", characters(v.note), v.id);
    over("unpackedBytesPerVersion", size, v.id);
    const user = itemOwner.get(v.itemId)!;
    bytes.set(user, (bytes.get(user) ?? 0) + Math.max(size, LIMITS.countedBytesPerVersion));
  }
  const live = rows.ApiToken.filter((t) => t.revokedAt === null && (t.expiresAt as string) > cutoverAt);
  const each: [Limit, string[]][] = [
    ["itemsPerUser", [...itemOwner.values()]],
    ["collectionsPerUser", [...owner.values()]],
    ["tokensPerUser", live.map((t) => t.userId as string)],
  ];
  for (const [limit, users] of each) for (const [user, list] of groupBy(users, (u) => u)) over(limit, list.length, user);
  for (const [user, total] of bytes) over("storedBytesPerUser", total, user);
  over("storedBytesPerInstance", [...bytes.values()].reduce((a, b) => a + b, 0), "instance");
}
