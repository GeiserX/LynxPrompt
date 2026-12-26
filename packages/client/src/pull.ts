import { pathKey, type FileContent, type Kind } from "../../core/src";
import { isId, type Item, type Summary } from "./api";
import { sha256 } from "./files";
import { linkOf, openSession, type Context } from "./login";
import { skillName } from "./old";
import { overlap, samePlace, type Workspace } from "./places";
import { Changes, planAt } from "./plan";
import { isProblem, Problem } from "./problem";
import { originOf } from "./server";
import { commandText, count, holdsAccess, line, listed, type Line, type Options } from "./text";
import { changeOf, clashes, consentFor, decide, localState, pathsOf, placeOf, seen, serverState, withLocal, type Entry, type Tracked } from "./tracking";
import { fill, type Values } from "./variables";
import { describe, fileList, oldText, orNull, placesNow, Question, resetText, takeAll, titleOf, Work, type Copy, type Old, type Where } from "./work";

export type PullOptions = Where & {
  /** Items, collections, names, addresses, or places that are linked. None is everything that is linked. */
  what?: string[];
  to?: string[]; agent?: string; values?: Values;
  /** `"ask"` puts every file that is replaced into the question, also one with values that were filled in. `true` is a yes that was given before, and the files are only told. */
  replace?: boolean | "ask"; keep?: boolean; allowCommands?: boolean; yes?: boolean;
};
export type Pulled = {
  id: string; name: string | null; kind: Kind; version: number; targets: string[];
  result: "installed" | "updated" | "unchanged" | "changed here" | "kept" | "gone"; written: string[]; removed: string[];
};

/** What the person named: one item, and maybe one of its places, its version, or an entry of 4.x. */
type Found = { id: string; target?: string; version?: number; old?: Old; byId?: boolean };
type Job = {
  item: Item; files: FileContent[]; entry: Entry | null; fresh: boolean;
  /** Every place after the pull, and the ones that this pull writes. */
  targets: string[]; write: string[];
  named: { item: boolean; places: string[]; version: boolean }; guessed: boolean; unconfirmed: boolean; mayReplace: boolean;
  /** Places that the link leaves, because the skill has another name now. */
  leaves: string[];
  /** What lies at each place, when that is not the same everywhere. */
  bases?: Map<string, Tracked[]>;
  /** Values may lie in one of the targets. With `reset`, this pull takes them out. */
  isFilled: boolean; reset: boolean;
};

export async function pull(context: Context, options: PullOptions): Promise<Pulled[]> {
  const what = [...(options.what ?? [])];
  const link = what[0] === undefined ? null : linkOf(what[0]);
  if (link) what.shift();
  const loose = what.find(holdsAccess);
  if (loose !== undefined) throw new Problem("usage", line`${loose} is not a share link that can be used here. It has to be the first thing after lynxp pull, whole, in quotes and only one: https://<server>/share#lpr_….`);
  // All that names a server, before a question or a request: one command talks to one server
  const typed = context.settings.env.LYNXPROMPT_API_URL?.trim();
  const servers = [
    ...(typed ? [{ typed: "LYNXPROMPT_API_URL", origin: originOf(typed).origin }] : []),
    ...(link ? [{ typed: typed ? "the share link" : "The share link", origin: link.origin }] : []),
    ...what.map(addressOf).filter((a) => a !== null),
  ];
  const stray = servers.find((s) => s.origin !== servers[0].origin);
  if (stray) throw new Problem("other_server", line`${servers[0].typed} is for ${servers[0].origin}, and ${stray.typed} is for ${stray.origin}. One command works with one server. ${typed ? "Run it without LYNXPROMPT_API_URL." : "Pull them one after the other."}`);
  const session = await openSession(context, servers[0]?.origin, link?.token);
  const work = await Work.open(context, options, session);
  try {
    return await new Pull(work, options).run(what, link !== null);
  } finally {
    work.close();
  }
}

type Address = { typed: string; origin: string; collection: string; item?: string; version?: number };
/** The page of an item or a collection. Null is an id, a name or a place. */
function addressOf(typed: string): Address | null {
  if (!/^https?:/i.test(typed)) return null;
  const match = /^(https?:\/\/[^/?#]+)\/c\/([^/?#]+)(?:\/([^/?#@]+))?\/?(?:@(\d+))?$/i.exec(typed);
  if (!match) throw new Problem("usage", line`${typed} is not the address of an item, a collection or a share link.`);
  const [, server, collection, item, version] = match;
  return { typed, origin: originOf(server).origin, collection, ...(item !== undefined && { item }), ...(version !== undefined && { version: Number(version) }) };
}

class Pull {
  private readonly out: Pulled[] = [];
  private readonly jobs: Job[] = [];
  private byAddress = false;
  private readonly versions = new Map<string, Promise<{ item: Item; files: FileContent[] }>>();
  constructor(private readonly work: Work, private readonly options: PullOptions) {}

  async run(what: string[], link: boolean): Promise<Pulled[]> {
    const { options } = this;
    if ((options.to || options.agent || options.keep || options.values) && !what.length && !link) throw new Problem("usage", line`Name the item that this is for.`);
    this.byAddress = what.some((typed) => addressOf(typed) !== null);
    if (options.keep && options.replace) throw new Problem("usage", line`--keep and --replace exclude each other.`);
    if (what.length || link) await this.named(what, link);
    else await this.everything();
    if (options.to && this.jobs.length > 1) throw new Problem("usage", line`--to names a place for one item, and this names ${this.jobs.length}.`);
    await this.carryOut();
    return this.out;
  }
  /** The command that a person types to go on with an item. It chooses the same server again. */
  private command({ id, collectionId, version }: Pick<Item, "id" | "collectionId" | "version">, { exact, ...more }: Options & { to: string[]; exact?: boolean }): Line {
    const { ws, session } = this.work;
    const name = `${this.byAddress ? `${session.origin}/c/${collectionId}/` : ""}${id}${exact ? `@${version}` : ""}`;
    return ws.command("pull", { what: [...(session.from === "link" ? ["<share link>"] : []), name], ...more });
  }
  /** The options that the person gave, without the values. */
  private get given(): Options {
    const { replace, yes, allowCommands, values } = this.options;
    return { replace: Boolean(replace), yes, "allow-commands": allowCommands, vars: values && Object.keys(values).map((name) => `${name}=<value>`) };
  }
  private version(id: string) {
    if (!this.versions.has(id)) this.versions.set(id, this.work.api.version(id));
    return this.versions.get(id)!;
  }

  // ---- what to do

  private async everything(): Promise<void> {
    const { work } = this;
    // Values are given per item, so that one is never part of a pull of everything
    const newer = (await work.takeOver()).filter((o) => o.outcome === "pull" && !o.entry.variables);
    for (const old of newer) {
      const copies = newer.filter((o) => o.server!.item.id === old.server!.item.id);
      if (copies[0] === old) await this.fromOld(old, null, copies.slice(1));
    }
    if (!work.entries.length && !this.jobs.length) return work.tell(line`Nothing is linked here. Get an item with ${work.ws.command("pull", { what: ["<item or collection>"] })}.`);
    await this.update(work.entries.filter((e) => !this.jobs.some((j) => j.item.id === e.id)), null);
  }

  /** Links that exist, against the server. `target` is the copy that the person named. */
  private async update(entries: Entry[], found: Found | null): Promise<void> {
    const { work, options } = this;
    const now = await work.now(entries);
    const refused: Line[] = [];
    for (const entry of entries) {
      const at = now.get(entry.id) ?? null;
      const copies = work.copies(entry, false);
      const same = copies.every((c) => JSON.stringify(seen(c.files)) === JSON.stringify(seen(copies[0].files)));
      const local = localState(copies.map((c) => c.states), same);
      const server = serverState(entry, at);
      const isFilled = work.holder(entry.targets, entry) !== null;
      const say = (result: Pulled["result"]) => this.out.push({ id: entry.id, name: at?.name ?? null, kind: entry.kind, version: entry.version, targets: entry.targets, result, written: [], removed: [] });
      if (at && at.collectionId !== entry.collectionId) work.tell(line`${at.name} was moved to another collection. The next push asks before it follows.`);
      if (options.keep && at) {
        await this.keep(entry, found);
        continue;
      }
      // Also when no file differs: only this lets the place be sent again
      if (at && found && options.replace && (isFilled || entry.filled)) {
        await this.add(entry.id, entry, entry.targets, entry.targets, found, { mayReplace: true });
        continue;
      }
      const todo = decide("pull", local, server, found?.target !== undefined);
      const again = found && options.replace;
      if (isFilled && !["nothing", "say gone", "say changed"].includes(todo)) throw this.needsValues(await this.version(entry.id), entry.targets);
      switch (todo) {
        case "say gone":
          work.tell(line`${entry.targets[0]}: the server does not show this item to you any more. The files stay as they are.`);
          say("gone");
          continue;
        case "nothing": say("unchanged"); continue;
        case "refuse older":
          if (options.replace) break;
          refused.push(olderText(work.ws, at!, entry));
          continue;
        case "say changed":
          if (!again) {
            work.tell(line`${entry.targets[0]} is changed here, and the server has nothing newer: ${fileList(changedIn(copies))}.`);
            say("changed here");
            continue;
          }
          break;
        case "refuse copies":
          refused.push(line`${at!.name}: the copies ${listed(entry.targets)} differ. Name the one to write, for example ${work.ws.command("pull", { at: worst(copies) })}.`);
          continue;
        case "refuse": {
          if (options.replace) break;
          const { replaces, stays, now } = await this.conflicts(entry);
          const keep = work.ws.command("pull", { at: entry.targets[0], keep: true });
          if (!replaces.length && !stays.length) break;
          const next = stays.length
            ? line`The new version no longer has ${fileList(stays)}, and a changed file is never deleted. Delete it yourself, or keep your files for the next push with ${keep}.`
            : line`Then ${takeAll(work.ws, entry, now)} takes the server's files, and ${keep} keeps yours for the next push.`;
          refused.push(line`${at!.name}: changed here and on the server. Here: ${fileList([...replaces, ...stays])}. Compare with ${work.ws.command("diff", { at: entry.targets[0] })}. ${next}`);
          continue;
        }
      }
      const all = todo === "write all" || server === "newer" || server === "older" || (found?.target === undefined);
      await this.add(entry.id, entry, entry.targets, all ? entry.targets : [found!.target!], found, { mayReplace: todo === "write named" || todo === "write all" });
    }
    if (refused.length) throw new Problem("conflict", [...refused, line`Nothing was changed.`].join("\n") as Line, { items: refused.length });
  }
  /** The files that a pull of the newest version would lose. */
  private async conflicts(entry: Entry): Promise<{ replaces: string[]; stays: string[]; now: { item: Item; files: FileContent[] } }> {
    const now = await this.version(entry.id);
    const { item, files } = now;
    const plans = entry.targets.map((target) => planAt(this.work.ws.root, entry.kind, target, entry.files, files, item.files));
    return { replaces: plans.flatMap((p) => p.replaces), stays: plans.flatMap((p) => p.stays), now };
  }

  private async named(what: string[], link: boolean): Promise<void> {
    const { work, options } = this;
    const found = (await Promise.all(what.length ? what.map((typed) => this.find(typed, link)) : [this.ofLink()])).flat();
    // A name that another one covers can still ask for a version
    for (const one of found) if (one.version !== undefined) await this.exact(one);
    for (const one of found.filter((f, i) => found.findIndex((g) => g.id === f.id) === i)) {
      const entry = work.entries.find((e) => e.id === one.id) ?? null;
      if (one.old && !entry) {
        await this.fromOld(one.old, one);
        continue;
      }
      if (entry && !options.to && !options.agent && !options.values) {
        await this.exact(one);
        await this.update([entry], one);
        continue;
      }
      if (options.keep) throw new Problem("usage", line`--keep is for a place that is linked already.`);
      const { item, files } = await this.exact(one);
      const to = options.to?.map((typed) => this.typedTarget(typed));
      const skill = item.kind === "skill" ? skillName(files) : undefined;
      const leaves = to && entry ? entry.targets.filter((t) => !to.some((n) => samePlace(n, t)) && !work.ws.fits(item, files, t, skill)) : [];
      const linked = entry?.targets.filter((t) => !leaves.includes(t)) ?? [];
      const wanted = to ? { targets: to, guessed: false } : entry && !options.agent ? { targets: entry.targets, guessed: false } : work.ws.defaults(item, files, options.agent);
      const targets = [...linked, ...wanted.targets.filter((t) => !linked.some((e) => samePlace(e, t)))];
      const write = entry && entry.version !== item.version ? targets : wanted.targets.map((t) => targets.find((e) => samePlace(e, t))!);
      await this.add(one.id, entry, targets, write, one, { places: to, guessed: wanted.guessed, leaves });
    }
  }
  private typedTarget(typed: string): string {
    const target = this.work.ws.target(typed);
    if (target === null) throw new Problem("no_place", line`${typed} lies outside of ${this.work.ws.folder}.`);
    return target;
  }
  /** Reads the item, and stops when the person named another version than the current one. */
  private async exact(found: Found) {
    const got = await this.version(found.id).catch(orNull);
    if (!got) throw this.notShown(found.id);
    if (found.version !== undefined && found.version !== got.item.version) {
      throw new Problem("other_version", line`${got.item.name} is at version ${got.item.version} now, not at ${found.version}. Only the current version can be installed. Look at it, and name that one.`, { currentVersion: got.item.version });
    }
    return got;
  }

  /** For a server, something private and something that does not exist are the same answer. */
  private notShown(id: string): Problem {
    const { origin, token } = this.work.session;
    return new Problem("not_found", token === null
      ? line`${origin} does not show ${id} without a login. If it is private, run ${commandText("login", { server: origin })} first.`
      : line`${origin} does not show ${id} to you. It may be gone, or it needs another login.`);
  }

  /** `more` are other copies of the same item, for one link with all of them. */
  private async fromOld(old: Old, found: Found | null = null, more: Old[] = []): Promise<void> {
    const { work, options } = this;
    const { server, target, entry } = old;
    if (!server || target === undefined || !["pull", "choose", "missing"].includes(old.outcome)) throw new Problem("old_link", oldText(work.ws, entry.file, old.outcome));
    if (old.outcome === "choose" && !options.replace && !options.keep) throw new Problem("old_link", oldText(work.ws, entry.file, old.outcome));
    const { item } = server;
    this.versions.set(item.id, Promise.resolve(server));
    const base = { id: item.id, kind: item.kind, version: item.version, collectionId: item.collectionId, updatedAt: item.updatedAt, targets: [target], unconfirmed: true as const };
    if (options.keep) {
      await work.notFilled([target], null);
      work.put({ ...base, files: item.files });
      this.out.push({ id: item.id, name: item.name, kind: item.kind, version: item.version, targets: [target], result: "kept", written: [], removed: [] });
      return;
    }
    // What 4.x left there is the base: the pull may replace that file and no other one
    const main = item.files.find((f) => f.path === "SKILL.md") ?? item.files[0];
    const known = (o: Old): Tracked[] => (o.outcome === "pull" ? [withLocal({ ...main, executable: main.executable && this.executableAt(o.entry.file) }, sha256(o.disk!))] : []);
    const bases = new Map([old, ...more].map((o) => [o.target!, known(o)]));
    const targets = [...bases.keys()];
    await this.add(item.id, { ...base, targets, files: known(old), ...(entry.variables && { filled: [target] }) }, targets, targets, found, { fresh: true, bases });
  }
  private needsValues({ item, files }: { item: Item; files: FileContent[] }, targets: string[]): Problem {
    const now = placesNow({ targets }, { item, files });
    return new Problem("filled", line`${item.name} was written at ${listed(targets)} with values of your own.${now.yes ? ` The skill is called ${skillName(files)!} now, so it needs another folder.` : ""} To fill them in again, run ${this.command(item, { ...now, vars: ["NAME=<value>"] })}. ${resetText(this.command(item, { ...now, replace: true }))}`);
  }
  private executableAt(path: string): boolean { return this.work.ws.root.read(path)?.executable ?? false; }

  private async add(
    id: string, entry: Entry | null, targets: string[], write: string[], found: Found | null,
    more: { places?: string[]; guessed?: boolean; mayReplace?: boolean; fresh?: boolean; leaves?: string[]; bases?: Job["bases"] } = {}
  ): Promise<void> {
    const { item, files } = await this.version(id);
    if (entry && entry.kind !== item.kind) throw new Problem("tracking", line`${item.name} is of the kind ${item.kind}, and the tracking file says ${entry.kind}. Repair ${this.work.ws.tracking}, or take it back from git.`);
    if (entry && !this.options.replace && serverState(entry, item) === "older") throw new Problem("conflict", olderText(this.work.ws, item, entry));
    const isFilled = this.work.holder(targets, entry) !== null;
    if (isFilled && !this.options.values && !this.options.replace) throw this.needsValues({ item, files }, targets);
    const skill = item.kind === "skill" ? skillName(files) : undefined;
    const old = targets.filter((t) => entry?.targets.includes(t) && skill !== undefined && t.split("/").at(-1) !== skill);
    if (old.length) {
      throw new Problem("no_place", line`The skill ${item.name} is called ${skill!} now, so ${listed(old)} is no place for it any more. Nothing was changed. To link it at its new place, run ${this.command(item, { ...this.given, ...placesNow({ targets }, { item, files }) })}. The files that are here stay.`);
    }
    for (const target of targets) this.work.ws.check(item, files, target, skill);
    const reset = Boolean(this.options.replace) && !this.options.values && (isFilled || entry?.filled !== undefined);
    this.jobs.push({
      isFilled, reset,
      item, files, entry, fresh: more.fresh ?? entry === null, targets, write: reset ? targets : write, guessed: more.guessed ?? false, unconfirmed: entry?.unconfirmed ?? false, mayReplace: more.mayReplace ?? entry === null, leaves: more.leaves ?? [], bases: more.bases,
      named: { item: found?.byId ?? false, places: more.places ?? [], version: found?.version !== undefined },
    });
  }

  /** Links to the current version and leaves the files as they are. The next push saves them on top of it. */
  private async keep(entry: Entry, found: Found | null): Promise<void> {
    if (!found) return;
    const { item } = await this.version(entry.id);
    await this.work.notFilled(entry.targets, entry);
    this.work.put({ ...entry, version: item.version, updatedAt: item.updatedAt, files: item.files });
    this.out.push({ id: item.id, name: item.name, kind: item.kind, version: item.version, targets: entry.targets, result: "kept", written: [], removed: [] });
  }

  // ---- names

  private async ofLink(): Promise<Found[]> {
    const me = await this.work.api.me();
    return this.chosen(await this.work.api.items({ collection: me.collectionId! }));
  }

  private async find(typed: string, link: boolean): Promise<Found[]> {
    const { work } = this;
    const { api, session } = work;
    const address = addressOf(typed);
    if (address) {
      const { item, version, collection } = address;
      return item === undefined ? this.ofCollection(collection) : [{ id: item, byId: true, ...(version !== undefined && { version }) }];
    }
    const target = work.ws.target(typed);
    if (target !== null) {
      const inside = (e: Entry) => e.targets.find((t) => samePlace(t, target) || (e.kind === "skill" && samePlace(t, target.slice(0, t.length)) && target[t.length] === "/"));
      const entry = work.entries.find(inside);
      if (entry) return [{ id: entry.id, target: inside(entry) }];
      const [old] = await work.old((e) => samePlace(e.file, target) || samePlace(e.file, `${target}/SKILL.md`));
      if (old?.link) {
        work.put(old.link);
        work.tell(oldText(work.ws, old.entry.file, old.outcome));
        return [{ id: old.link.id, target: old.target }];
      }
      if (old) return [{ id: old.server?.item.id ?? old.entry.id, target, old }];
    }
    const [, name, version] = /^(.+?)(?:@(\d+))?$/s.exec(typed)!;
    const more = version ? { version: Number(version) } : {};
    if (isId(name)) {
      if (work.entries.some((e) => e.id === name) || (await this.version(name).catch(orNull))) return [{ id: name, byId: true, ...more }];
      this.versions.delete(name);
      const items = await this.ofCollection(name).catch(orNull);
      if (items) return items;
    }
    if (!session.token) throw new Problem("not_found", line`${session.origin} shows nothing called ${typed} without a login. Give the id or the address of a public item, or run ${commandText("login", { server: session.origin })}.`);
    const items = await api.items({ q: name, ...(link && { collection: (await api.me()).collectionId! }) });
    const collections = link ? [] : await api.collections();
    const hits = [...items.filter((i) => i.name === name).map((i) => ({ ...i, what: i.kind as string })), ...collections.filter((c) => c.name === name).map((c) => ({ ...c, what: "collection" }))];
    if (!hits.length) throw new Problem("not_found", line`Nothing here is linked as ${typed}, and ${session.origin} has no item or collection with that name or id for this login.`);
    if (hits.length > 1) throw new Problem("ambiguous", line`${hits.length} things are called ${name}. Name one by its id: ${hits.map((h) => `${h.id} (${h.what})`).join(", ")}.`);
    return hits[0].what === "collection" ? this.ofCollection(hits[0].id) : [{ id: hits[0].id, ...more }];
  }
  private async ofCollection(id: string): Promise<Found[]> {
    const { api } = this.work;
    await api.collection(id).catch((error) => { throw isProblem(error, "not_found") ? this.notShown(id) : error; });
    return this.chosen(await api.items({ collection: id }));
  }
  /** With `-g` a collection gives only skills and agents. Instructions go there when the person names the item. */
  private chosen(items: Summary[]): Found[] {
    const { ws } = this.work;
    const wanted = items.filter((i) => ws.place === "project" || i.kind === "skill" || (i.kind === "agent" && this.options.agent !== undefined));
    if (items.length && !wanted.length) throw new Problem("no_place", line`Nothing in this collection goes to the home folder by itself. Name the item, and the agent with --for.`);
    if (!items.length) this.work.tell(line`The collection is empty.`);
    if (wanted.length < items.length) this.work.tell(line`${count(items.length - wanted.length, "item is", "items are")} left out: with -g a collection gives skills, and agents with --for.`);
    return wanted.map((i) => ({ id: i.id }));
  }

  // ---- ask, then write

  private async carryOut(): Promise<void> {
    const { work, jobs, options } = this;
    const { ws, session } = work;
    const linked = work.entries.filter((e) => !jobs.some((j) => j.item.id === e.id));
    const clash = clashes([...linked.map((e) => ({ id: e.id, paths: pathsOf(e, e.files) })), ...jobs.map((j) => ({ id: j.item.id, paths: pathsOf({ kind: j.item.kind, targets: j.targets }, j.files) }))]);
    if (clash.ids.length) {
      const names = clash.ids.map((id) => `${jobs.find((j) => j.item.id === id)?.item.name ?? "an item that is linked here"} (${id})`);
      throw new Problem("clash", line`${names.join(" and ")} would share ${listed(clash.paths)}. Nothing was changed. Pull one of them, or give it another place with --to.`, clash);
    }

    const changes = new Changes(ws.root);
    const question = new Question();
    const shown: Line[] = [];
    // What an option agreed to is still named
    const ask = (text: Line, isAgreed = false) => (isAgreed ? work.tell(text) : question.need(text));
    const answers: Parameters<Work["approve"]>[0] = [];
    const first: Entry[] = [];
    const reset = { places: [] as string[], files: new Map<string, string>() };
    const after: Entry[] = [];
    const results: Pulled[] = [];

    for (const job of jobs) {
      const { item, targets, entry, named, leaves } = job;
      const { mine } = item;
      const skill = item.kind === "skill" ? skillName(job.files) : undefined;
      // All places that may hold values of this link. One that is no target gets the files too, unless it is gone, unfit, or belongs to another link
      const holding = job.reset ? [...new Set([...targets, ...(entry?.filled ?? []), ...work.entries.flatMap((e) => e.filled ?? []).filter((f) => targets.some((t) => overlap(f, t)))])] : [];
      const detached = holding.filter((t) => !targets.includes(t) && ws.root.exists(t) && ws.fits(item, job.files, t, skill) && ![...linked, ...jobs].some((e) => e.targets.some((x) => overlap(x, t))));
      reset.places.push(...holding);
      for (const place of holding) for (const f of item.files) reset.files.set(pathKey(placeOf(item.kind, place, f.path)), f.sha256);
      const write = [...job.write, ...detached];
      const valued = options.values ? fill(job.files, options.values, (text) => work.tell(text)) : null;
      const files = valued ?? job.files;
      const next = item.files.map((f, i) => withLocal(f, sha256(files[i].data)));
      // A new place of a linked item holds nothing that the link covers
      const plans = write.map((target) => changes.add(item.kind, target, job.bases?.get(target) ?? (entry?.targets.includes(target) ? entry.files : []), files, next, job.isFilled ? line`move it to another place` : line`keep your files for the next push with ${ws.command("pull", { at: target, keep: true })}`, Boolean(options.replace)));
      const written = plans.flatMap((p) => p.writes.map((w) => w.path));
      const removes = plans.flatMap((p) => p.removals.map((r) => r.path));
      const replaces = plans.flatMap((p) => p.replaces);
      const gone = plans.flatMap((p) => p.deletes);
      const bits = plans.flatMap((p) => p.bits);
      if (bits.length) work.tell(line`  This changes who can execute: ${listed(bits)}.`);
      const fresh = files.filter((file) => plans.some((p) => p.writes.some((w) => w.data === file.data)));
      const isValued = next.some((f) => f.local !== undefined);
      const filled = isValued ? [...new Set([...(entry?.filled ?? []), ...targets])] : entry?.filled;
      const isWork = written.length > 0 || removes.length > 0;
      const isNamed = (t: string) => named.item && named.places.some((n) => samePlace(n, t));
      const title = titleOf(item, item.version);
      const about: Line[] = [];
      // How a script agrees: the whole command, with all that it needs
      const asked = question.about.length;
      const agree: Parameters<Pull["command"]>[1] = { ...this.given, to: job.write, exact: named.version };

      if (isWork) {
        const agreed = write.map((t) => work.approval(item.id, t));
        // The place came with the repository, and nobody here said yes to it
        const unknown = entry && !job.unconfirmed ? write.filter((t, i) => [...entry.targets, ...detached].includes(t) && !agreed[i].receive && !isNamed(t)) : [];
        const changes = agreed.map((a) => changeOf(a.agreed ?? null, item.version));
        const change = changes.find((c) => c === "first") ?? changes.find((c) => c === "newer") ?? "none";
        const groups = new Set(write.flatMap((t) => files.map((f) => ws.what(item.kind, placeOf(item.kind, t, f.path), skill)!)));
        const consent = [...groups].map((group) => consentFor({ mine, kind: item.kind, group, change, terminal: true, exact: named.version && Boolean(options.allowCommands) }));
        // Someone who agrees to files of others sees all of them, not only the new ones
        about.push(line`${title}${mine ? "" : `, from someone else on ${session.origin}`}, to ${listed(write)}:`, ...describe(item.kind, consent.includes("ask") ? files : fresh).lines);
        if (unknown.length) question.need(line`  ${title} is linked by a file of this folder. This machine never agreed that it writes to ${listed(unknown)}.`);
        agree.to = [...new Set([...job.write, ...unknown])];
        if (consent.includes("ask")) {
          question.need(line`  ${title} belongs to someone else, and programs run or follow what lies there.${change === "newer" ? " You agreed to another version of it." : ""}`);
          Object.assign(agree, { exact: true, "allow-commands": true });
        }
        if (job.unconfirmed) question.need(line`  ${title} was linked by version 4. This is the first write from that link.`);
        if (job.guessed) question.need(line`  Nobody knows the place of ${title}. ${listed(write)} is a guess. To name another place, use --to.`);
        if (replaces.length) {
          agree.replace = true;
          if (!options.replace && !job.mayReplace) throw new Problem("conflict", line`${item.name}: ${fileList(replaces)} would be replaced, and the link does not cover what is in there. Nothing was changed. To replace, run ${this.command(item, agree)}.`);
          ask(line`  This replaces files that are here already: ${listed(replaces)}.`, options.replace === true);
        }
        // The link covers a file with values, so it is not among the ones above
        const valued = job.reset && options.replace === "ask" ? plans.flatMap((p) => p.writes).filter((w) => w.before !== null && !replaces.includes(w.path)).map((w) => w.path) : [];
        if (valued.length) {
          agree.replace = true;
          question.need(line`  This takes out the values that were filled in here. The files of the server replace ${listed(valued)}.`);
        }
        if (gone.length) {
          agree.yes = true;
          ask(line`  The new version no longer has ${listed(gone)}. ${gone.length === 1 ? "It is" : "They are"} deleted here.`, options.yes);
        }
      }
      if (leaves.length) {
        agree.yes = true;
        ask(line`  ${title} got another name, so its link moves from ${listed(leaves)} to ${listed(targets)}. The files at ${listed(leaves)} stay as they are, without a link.`, options.yes);
      }
      if (question.about.length > asked) question.without.push(job.unconfirmed ? line`Run this command in a terminal once, because a link of version 4 needs a yes.` : line`To agree, run ${this.command(item, agree)}.`);
      shown.push(...about);
      const { unconfirmed: _, filled: __, ...kept } = entry ?? { unconfirmed: undefined, filled: undefined };
      const stays = entry && !isWork && entry.unconfirmed;
      after.push({
        ...(kept as Partial<Entry>), id: item.id, kind: item.kind, version: item.version, collectionId: job.fresh ? item.collectionId : entry!.collectionId, updatedAt: item.updatedAt,
        targets, files: next, ...(filled && { filled }), ...(stays && { unconfirmed: true as const }),
      });
      // An earlier base stays until the files are here
      if (isValued) first.push(entry?.files.length ? { ...entry, filled: filled! } : after.at(-1)!);
      // Someone's own item may also be sent from here. An item of others is only received, and nobody agreed to it when nothing was written
      answers.push({
        id: item.id, targets: isWork || job.fresh ? job.write : job.write.filter(isNamed),
        approval: { receive: true, ...(mine && (job.fresh || !entry) && { send: true as const }), ...(!mine && isWork && { agreed: item.version }) },
      });
      results.push({ id: item.id, name: item.name, kind: item.kind, version: item.version, targets, result: job.fresh ? "installed" : isWork ? "updated" : "unchanged", written, removed: removes });
    }

    await question.settle(work, line`Write these files?`, shown);
    // Before the files, so that the same command finishes when it is stopped
    work.approve(answers);
    await work.write(after, { writes: changes.writes, removals: changes.removals, first, ...(reset.places.length && { reset }) }, () => {
      this.out.push(...results);
    });
  }
}

const olderText = (ws: Workspace, at: { name: string; version: number }, entry: Entry): Line =>
  line`${at.name}: the server has version ${at.version}, and this folder has version ${entry.version}. The server went back, or somebody changed the tracking file. Compare with ${ws.command("diff", { at: entry.targets[0] })}. Then ${ws.command("pull", { at: entry.targets[0], keep: true })} links your files to version ${at.version} for the next push, and ${takeAll(ws, entry)} takes the server's files.`;
const changedIn = (copies: Copy[]) => [...new Set(copies.flatMap((c) => c.states.filter((s) => s.state === "changed" || s.state === "missing").map((s) => s.path)))];
/** The copy that a pull most likely has to write: one that is gone or changed. */
const worst = (copies: Copy[]) => (copies.find((c) => c.states.every((s) => s.state === "missing")) ?? copies.find((c) => c.states.some((s) => s.state !== "unchanged")) ?? copies[0]).target;
