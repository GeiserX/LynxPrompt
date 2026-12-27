import { checkKind, LIMITS, manifestOf, manifestText, readManifest, readZip, writeZip, type FileContent, type FileEntry, type Kind, type Manifest } from "../../core/src";
import kinds from "../../../spec/kinds.json";
import { DOWNLOAD_BYTES, noSecretIn, type Connection } from "./http";
import { Problem, ruled, unreadable } from "./problem";
import { line } from "./text";

// The calls of API v2 that a client needs. Every answer is read field by
// field: what this file returns has the shape that its type says.

export type Summary = { id: string; collectionId: string; mine: boolean; kind: Kind; name: string; description: string | null; version: number; updatedAt: string; fileCount: number; size: number };
/** `repositoryPath`: the folder in a project, `""` is its root, null is unknown. */
export type Item = Summary & { files: FileEntry[]; repositoryPath: string | null };
export type Collection = { id: string; name: string; public: boolean; personal: boolean; mine: boolean };
export type PublicSummary = Omit<Summary, "mine"> & { collectionName: string };
export type Me =
  | { actor: "token"; accountId: string; name: string | null; role: "read" | "write"; collectionId: string | null; expiresAt: string }
  | { actor: "read_link"; collectionId: string; expiresAt: string };

const ID = /^[A-Za-z0-9_-]{1,64}$/;
export const isId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

class Unread extends Error {}
const must = <T>(value: unknown, good: (v: unknown) => v is T): T => {
  if (!good(value)) throw new Unread();
  return value;
};
const text = (v: unknown): v is string => typeof v === "string";
const flag = (v: unknown): v is boolean => typeof v === "boolean";
const whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const textOrNull = (v: unknown): v is string | null => v === null || text(v);
const idOrNull = (v: unknown): v is string | null => v === null || isId(v);
const time = (v: unknown): v is string => text(v) && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v);
const list = (v: unknown): v is any[] => Array.isArray(v);
const role = (v: unknown): v is "read" | "write" => v === "read" || v === "write";
export const isKind = (v: unknown): v is Kind => text(v) && Object.hasOwn(kinds.kinds, v);

/** A name that an import took over may be longer than the limit. It is cut, so none fills the screen of a person who has to decide. */
const cut = (value: string, most: number): string => (value.length > most && [...value].length > most ? `${[...value].slice(0, most).join("")}…` : value);
const named = (v: unknown) => cut(must(v, text), LIMITS.nameCharacters);
const described = (v: unknown) => (v === null ? null : cut(must(v, text), LIMITS.descriptionCharacters));

const common = (v: any) => ({
  id: must(v.id, isId), collectionId: must(v.collectionId, isId), kind: must(v.kind, isKind), name: named(v.name), description: described(v.description),
  version: must(v.version, whole), updatedAt: must(v.updatedAt, time), fileCount: must(v.fileCount, whole), size: must(v.size, whole),
});
const summary = (account: boolean) => (v: any): Summary => ({ ...common(v), mine: must(v.mine, flag) && account });
const item = (account: boolean) => (v: any): Item => {
  let manifest: Manifest;
  try {
    manifest = readManifest(JSON.stringify(v.manifest));
  } catch {
    throw new Unread();
  }
  const about = summary(account)(v);
  // Only the owner sees the place. From anybody else it would be the server that chooses where files go
  return { ...about, files: manifest.files, repositoryPath: about.mine ? must(v.repositoryPath ?? null, textOrNull) : null };
};
const collection = (account: boolean) => (v: any): Collection => ({
  id: must(v.id, isId), name: named(v.name), personal: must(v.personal, flag), public: must(v.visibility, text) === "public", mine: (v.mine === undefined || must(v.mine, flag)) && account,
});

/** Whether the server may have done what it was asked for, although no answer of it says so. A refusal of LynxPrompt itself says that it did not. */
const mayBeDone = ({ code, details }: Problem) => (code === "network" ? details.sent !== false : details.sent === true);

const PAGES = 30;
/** `nextCursor` gives the next page with the same filter, and is null on the last one. */
export type Page<T> = { data: T[]; nextCursor: string | null };

export class Api {
  private readonly item_: (v: any) => Item;
  constructor(readonly connection: Connection) { this.item_ = item(connection.isAccount); }

  private read<T>(body: unknown, reader: (v: any) => T): T {
    try {
      return reader(body);
    } catch (error) {
      if (!(error instanceof Unread) && !(error instanceof TypeError)) throw error;
      throw unreadable(this.connection.origin);
    }
  }
  private async get<T>(path: string, reader: (v: any) => T): Promise<T> {
    return this.read((await this.connection.ask(`/api/v2${path}`)).body, reader);
  }
  private async page<T>(path: string, query: Record<string, string | undefined>, reader: (v: any) => T, limit: number, cursor?: string): Promise<Page<T>> {
    Object.values(query).forEach((text) => noSecretIn(text ?? ""));
    const search = new URLSearchParams({ limit: String(limit) });
    for (const [key, value] of Object.entries({ ...query, cursor })) if (value !== undefined) search.set(key, value);
    return this.get(`${path}?${search}`, (v) => ({ data: must(v.data, list).map(reader), nextCursor: must(v.nextCursor, textOrNull) }));
  }
  private async all<T>(path: string, query: Record<string, string | undefined>, reader: (v: any) => T): Promise<T[]> {
    const out: T[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < PAGES; pages++) {
      const page: Page<T> = await this.page(path, query, reader, 100, cursor);
      out.push(...page.data);
      if (!(cursor = page.nextCursor ?? undefined)) break;
    }
    return out;
  }
  /** Every id goes through here before it is part of an address. */
  private id(value: string): string {
    if (isId(value)) return value;
    throw new Problem("bad_id", line`${value} is not an id.`);
  }

  me(): Promise<Me> {
    return this.get("/me", (v): Me => v.actor === "token"
      ? { actor: "token", accountId: must(v.account.id, isId), name: must(v.account.name, textOrNull), role: must(v.token.role, role), collectionId: must(v.token.collectionId, idOrNull), expiresAt: must(v.token.expiresAt, time) }
      : { actor: must(v.actor, (x): x is "read_link" => x === "read_link"), collectionId: must(v.readLink.collectionId, isId), expiresAt: must(v.readLink.expiresAt, time) });
  }
  async item(id: string): Promise<Item> {
    const got = await this.get(`/items/${this.id(id)}`, this.item_);
    if (got.id !== id) throw new Problem("answer_refused", line`${this.connection.origin} sent another item instead of ${id}.`);
    return got;
  }
  items(filter: { collection?: string; q?: string; kind?: Kind }): Promise<Summary[]> {
    return this.all("/items", { ...filter, ...(filter.collection !== undefined && { collection: this.id(filter.collection) }) }, summary(this.connection.isAccount));
  }
  /** One page of `items`, `limit` at most 100. */
  itemsPage(filter: { q?: string; kind?: Kind }, limit: number, cursor?: string): Promise<Page<Summary>> {
    return this.page("/items", filter, summary(this.connection.isAccount), limit, cursor);
  }
  publicItemsPage(filter: { q?: string; kind?: Kind }, limit: number, cursor?: string): Promise<Page<PublicSummary>> {
    return this.page("/public/items", filter, (v) => ({ ...common(v), collectionName: named(v.collectionName) }), limit, cursor);
  }
  collections(): Promise<Collection[]> { return this.all("/collections", {}, collection(this.connection.isAccount)); }
  collection(id: string): Promise<Collection> { return this.get(`/collections/${this.id(id)}`, collection(this.connection.isAccount)); }

  /** The current version: what the server says about it, and the files. Nobody gets files that were not checked against the manifest and the rules of the kind. */
  async version(id: string): Promise<{ item: Item; files: FileContent[] }> {
    for (let tries = 0; ; tries++) {
      const about = await this.item(id);
      const answer = await this.connection.ask(`/api/v2/items/${this.id(id)}/archive`, { maxBytes: DOWNLOAD_BYTES });
      // Someone saved in between: read both again
      if (answer.headers["x-item-version"] !== String(about.version) && tries < 3) continue;
      const files = ruled(about.name, () => readZip(answer.bytes, "edit"));
      if (manifestText(manifestOf(files)) !== manifestText({ format: 1, files: about.files })) {
        throw new Problem("download_refused", line`The files of ${about.name} (${id}) are not the ones that the server lists, so they were not used. Try again. If it happens again, tell the operator of ${this.connection.origin}.`);
      }
      // An import keeps old versions that break these rules, but never as the current one
      ruled(about.name, () => checkKind(about.kind, files));
      return { item: about, files };
    }
  }

  private form(meta: object, files: FileContent[]): FormData {
    const form = new FormData();
    form.set("meta", JSON.stringify(meta));
    if (files.length) form.set("archive", new Blob([new Uint8Array(writeZip(files))]), "files.zip");
    return form;
  }
  /** Two items may have the same name, so a create is never sent twice. When its answer got lost, the message says to look first. */
  async create(meta: { collectionId: string; kind: Kind; name?: string; description?: string; repositoryPath?: string; note?: string }, files: FileContent[]): Promise<Item> {
    try {
      return await this.write("/items", { method: "POST", form: this.form(meta, files) }, this.item_);
    } catch (error) {
      if (!(error instanceof Problem) || !mayBeDone(error)) throw error;
      const { origin } = this.connection;
      const why = error.details.status === undefined ? error.line : line`A proxy or something else on the way answered in place of ${origin} (${String(error.details.status)}).`;
      throw new Problem(error.code, line`${why} Nobody knows whether the item was saved. Look at ${origin}/library before you try again.`, { ...error.details, unknown: true });
    }
  }
  /**
   * Saves files on top of a version. `wanted` is the whole version that has to
   * result. An answer that got lost is asked for again. When no later answer
   * tells what became of it, the item does: with these files it is saved, and
   * else nobody knows.
   */
  async save(id: string, base: { baseVersion: number; baseCollectionId: string }, edit: { files: FileContent[]; deleted: string[]; note?: string }, wanted: FileEntry[]): Promise<{ item: Item; created: boolean }> {
    const same = (got: Item) => manifestText({ format: 1, files: got.files }) === manifestText({ format: 1, files: wanted });
    const { files, ...rest } = edit;
    let saved: { item: Item; created: boolean };
    let isLost = false;
    for (let tries = 0; ; tries++) {
      try {
        saved = await this.write(`/items/${this.id(id)}/versions`, { method: "POST", form: this.form({ ...base, ...rest }, files) }, (v) => ({ item: this.item_(v.item), created: must(v.created, flag) }));
        break;
      } catch (error) {
        if (!(error instanceof Problem)) throw error;
        const isOpen = mayBeDone(error);
        isLost ||= isOpen;
        if ((isOpen || error.code === "network") && tries < 2) continue;
        if (!isLost && error.code !== "version_conflict") throw error;
        const now = await this.item(id).catch((e) => { if (isLost) return null; throw e; });
        if (now && same(now)) {
          saved = { item: now, created: isLost };
          break;
        }
        if (!isLost) throw error;
        throw new Problem("network", line`${error.line} An earlier answer from ${this.connection.origin} got lost, so nobody knows whether the item ${id} got a new version. Run the same command again later. It checks there first and saves nothing twice.`, { ...error.details, id, unknown: true });
      }
    }
    if (!same(saved.item)) throw new Problem("answer_refused", line`The files that ${this.connection.origin} saved are not the ones that were sent. Compare that item with your files before you go on.`);
    return saved;
  }
  async update(id: string, change: { baseUpdatedAt: string; name?: string; description?: string }): Promise<Item> {
    return this.write(`/items/${this.id(id)}`, { method: "PATCH", json: change }, this.item_);
  }
  private async write<T>(path: string, ask: Parameters<Connection["ask"]>[1], reader: (v: any) => T): Promise<T> {
    return this.read((await this.connection.ask(`/api/v2${path}`, ask)).body, reader);
  }
}
