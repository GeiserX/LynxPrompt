import { pathKey, type FileContent, type Kind } from "../../core/src";
import { isId, type Item, type Summary } from "./api";
import { sha256 } from "./files";
import { linkOf, openSession, type Context } from "./login";
import { newIdOf, skillName } from "./old";
import { overlap, samePlace } from "./places";
import { Changes, keepAt, lossesAt, spelledAt, type Plan } from "./plan";
import { isProblem, Problem } from "./problem";
import { originOf } from "./server";
import { commandText, count, holdsAccess, line, listed, type Line, type Options } from "./text";
import { changeOf, clashes, consentFor, decide, localState, pathsOf, placeOf, serverState, withLocal, type Entry, type Spelled, type Tracked } from "./tracking";
import { fill, type Values } from "./variables";
import { conflictText, describe, fileList, mayBeOldText, olderText, oldText, orNull, placesNow, Question, resetText, titleOf, Work, type Copy, type Old, type Where } from "./work";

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
  /** The one file that a link of version 4 knows. */
  main?: string;
  /** Values may lie in one of the targets. With `reset`, this pull takes them out. */
  isFilled: boolean; reset: boolean;
  /** `--keep`: the files that were changed here stay. */
  keep: boolean;
};

export async function pull(context: Context, options: PullOptions): Promise<Pulled[]> {
  const what = [...(options.what ?? [])];
  const link = what[0] === undefined ? null : linkOf(what[0]);
  if (link) what.shift();
  const loose = what.find(holdsAccess);
  if (loose !== undefined) throw new Problem("usage", line`${loose} is not a read link that can be used here. Give one whole read link, in quotes, as the first argument of lynxp pull: https://<server>/share#lpr_….`);
  // All that names a server, before a question or a request: one command talks to one server
  const typed = context.settings.env.LYNXPROMPT_API_URL?.trim();
  const servers = [
    ...(typed ? [{ typed: "LYNXPROMPT_API_URL", origin: originOf(typed).origin }] : []),
    ...(link ? [{ typed: typed ? "the read link" : "The read link", origin: link.origin }] : []),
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
  if (!match) throw new Problem("usage", line`${typed} is not the address of an item, a collection or a read link.`);
  const [, server, collection, item, version] = match;
  return { typed, origin: originOf(server).origin, collection, ...(item !== undefined && { item }), ...(version !== undefined && { version: Number(version) }) };
}

class Pull {
  private readonly out: Pulled[] = [];
  private readonly jobs: Job[] = [];
  private byAddress = false;
  /** Links that the server does not show, when this machine has no login there. */
  private readonly hidden: string[] = [];
  private readonly versions = new Map<string, Promise<{ item: Item; files: FileContent[] }>>();
  constructor(private readonly work: Work, private readonly options: PullOptions) {}

  async run(what: string[], link: boolean): Promise<Pulled[]> {
    const { options } = this;
    if ((options.to || options.agent || options.keep || options.values) && !what.length && !link) throw new Problem("usage", line`Name the item that --to, --for, --keep or --vars is for.`);
    this.byAddress = what.some((typed) => addressOf(typed) !== null);
    if (options.keep && options.replace) throw new Problem("usage", line`Use --keep or --replace, not both.`);
    if (what.length || link) await this.named(what, link);
    else await this.everything();
    if (options.to && this.jobs.length > 1) throw new Problem("usage", line`--to works for one item only, and this pull has ${this.jobs.length}.`);
    await this.carryOut();
    return this.out;
  }
  /** The command that a person types to go on with an item. It chooses the same server again. */
  private command({ id, collectionId, version }: Pick<Item, "id" | "collectionId" | "version">, { exact, ...more }: Options & { to: string[]; exact?: boolean }): Line {
    const { ws, session } = this.work;
    const name = `${this.byAddress ? `${session.origin}/c/${collectionId}/` : ""}${id}${exact ? `@${version}` : ""}`;
    return ws.command("pull", { what: [...(session.from === "link" ? ["<read link>"] : []), name], ...more });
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
    const linked = await work.takeOver();
    const newer = linked.filter((o) => o.outcome === "pull" && !o.entry.variables);
    for (const old of newer) {
      const copies = newer.filter((o) => o.server!.item.id === old.server!.item.id);
      if (copies[0] === old) await this.fromOld(old, null, copies.slice(1));
    }
    if (work.session.token === null) this.hidden.push(...linked.filter((o) => o.outcome === "gone" && !work.linkAt(o.entry.file)).map((o) => o.entry.file));
    if (!work.entries.length && !this.jobs.length && !this.hidden.length) return work.tell(line`Nothing is linked here. Get an item with ${work.ws.command("pull", { what: ["<item or collection>"] })}.`);
    await this.update(work.entries.filter((e) => !this.jobs.some((j) => j.item.id === e.id)), null);
    if (!this.hidden.length) return;
    // Nothing came, and maybe only a login is missing. A script must not take that for done
    if (!this.jobs.length && this.out.every((o) => o.result === "gone")) throw work.notShown(...this.hidden);
    work.tell(work.hiddenText(this.hidden));
  }

  /** Links that exist, against the server. `target` is the copy that the person named. */
  private async update(entries: Entry[], found: Found | null): Promise<void> {
    const { work, options } = this;
    const now = await work.now(entries);
    const refused: Line[] = [];
    work.note(entries);
    for (const entry of entries) {
      const at = now.get(entry.id) ?? null;
      const { copies, local, only } = work.state(entry, false);
      const changed = only?.target ?? entry.targets[0];
      const mayBeOld = only !== null && !work.noted(entry).includes(only.target);
      const server = serverState(entry, at);
      const isFilled = work.holder(entry.targets, entry) !== null;
      const say = (result: Pulled["result"]) => this.out.push({ id: entry.id, name: at?.name ?? null, kind: entry.kind, version: entry.version, targets: entry.targets, result, written: [], removed: [] });
      if (at && at.collectionId !== entry.collectionId) work.tell(line`${at.name} was moved to another collection. The next push asks before it saves there.`);
      if (options.keep && at) {
        await this.keep(entry, found);
        continue;
      }
      // Also when no file differs: only this lets the place be sent again
      if (at && found && options.replace && (isFilled || entry.filled)) {
        await this.add(entry.id, entry, entry.targets, entry.targets, found, { mayReplace: true });
        continue;
      }
      const todo = decide("pull", only && found?.target === undefined ? localState([only.states], true) : local, server, found?.target !== undefined);
      const again = found && options.replace;
      if (isFilled && !["nothing", "say gone", "say changed"].includes(todo)) throw this.needsValues(await this.version(entry.id), entry.targets);
      switch (todo) {
        case "say gone":
          // It was there a moment ago, when this pull read it by its name
          if (found) throw work.notShown(entry.targets[0]);
          if (work.session.token === null) this.hidden.push(entry.targets[0]);
          else work.tell(line`${work.hiddenText([entry.targets[0]])}${local === "missing" ? "" : " The files here stay as they are."}`);
          say("gone");
          continue;
        case "nothing": say("unchanged"); continue;
        case "refuse older":
          if (options.replace) break;
          refused.push(await this.older(entry));
          continue;
        case "say changed":
          if (!again) {
            const at = copies.filter((c) => changedIn([c]).length).map((c) => c.target);
            // Each command writes one copy
            const undo = at.map((target) => work.ws.command("pull", { at: target, replace: true })).join(" and ") as Line;
            if (only && mayBeOld && !isFilled && !entry.filled) work.tell(line`${mayBeOldText(work.ws, entry, work.copies({ ...entry, targets: [only.target] }, true)[0])} The server has nothing newer.`);
            else work.tell(line`${listed(at)} ${at.length === 1 ? "is" : "are"} changed here, and the server has nothing newer: ${fileList(changedIn(copies))}.${isFilled || entry.filled ? "" : line` To undo that, run ${undo}.`}`);
            say("changed here");
            continue;
          }
          break;
        case "refuse copies":
          refused.push(line`${at!.name}: the copies ${listed(entry.targets)} differ. Name the one to write, for example ${work.ws.command("pull", { at: worst(copies) })}.`);
          continue;
        case "refuse": {
          if (options.replace) break;
          const now = await this.version(entry.id);
          const { replaces, stays } = lossesAt(work.ws.root, entry, now.item.files);
          if (!replaces.length && !stays.length) break;
          refused.push(conflictText(work.ws, entry, now, [...replaces, ...stays], stays, changed, mayBeOld));
          continue;
        }
      }
      const all = todo === "write all" || server === "newer" || server === "older" || (found?.target === undefined);
      await this.add(entry.id, entry, entry.targets, all ? entry.targets : [found!.target!], found, { mayReplace: todo === "write named" || todo === "write all" });
    }
    if (refused.length) throw new Problem("conflict", [...refused, line`Nothing was changed.`].join("\n") as Line, { items: refused.length });
  }
  private async older(entry: Entry): Promise<Line> {
    const item = await this.work.api.item(entry.id);
    return olderText(this.work.ws, item, entry, lossesAt(this.work.ws.root, entry, item.files).stays);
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
      // With --keep, --to only says that the person knows the places of the link
      const isLinked = options.keep && options.to?.every((typed) => entry?.targets.some((t) => samePlace(t, work.ws.inside(typed))));
      if (entry && (!options.to || isLinked) && !options.agent && !options.values) {
        await this.exact(one);
        await this.update([entry], one);
        continue;
      }
      if (options.keep) throw new Problem("usage", line`--keep is for a place that is linked already.`);
      const { item, files } = await this.exact(one);
      const to = options.to?.map((typed) => work.ws.inside(typed));
      const skill = item.kind === "skill" ? skillName(files) : undefined;
      const leaves = to && entry ? entry.targets.filter((t) => !to.some((n) => samePlace(n, t)) && !work.ws.fits(item, files, t, skill)) : [];
      const linked = entry?.targets.filter((t) => !leaves.includes(t)) ?? [];
      const wanted = to ? { targets: to, guessed: false } : entry && !options.agent ? { targets: entry.targets, guessed: false } : work.ws.defaults(item, files, options.agent);
      const targets = [...linked, ...wanted.targets.filter((t) => !linked.some((e) => samePlace(e, t)))];
      const write = entry && entry.version !== item.version ? targets : wanted.targets.map((t) => targets.find((e) => samePlace(e, t))!);
      await this.add(one.id, entry, targets, write, one, { places: to, guessed: wanted.guessed, leaves });
    }
  }
  /** Reads the item, and stops when the person named another version than the current one. */
  private async exact(found: Found) {
    const got = await this.version(found.id).catch(orNull);
    if (!got) throw this.work.notShown(found.id);
    if (found.version !== undefined && found.version !== got.item.version) {
      throw new Problem("other_version", line`${got.item.name} is at version ${got.item.version} now, not at ${found.version}. Only the current version can be installed. Look at it, and name that one.`, { currentVersion: got.item.version });
    }
    return got;
  }

  /** `more` are other copies of the same item, for one link with all of them. */
  private async fromOld(old: Old, found: Found | null = null, more: Old[] = []): Promise<void> {
    const { work, options } = this;
    const { server, target, entry } = old;
    if (old.outcome === "gone") throw work.notShown(entry.file);
    if (!server || target === undefined || !["pull", "choose", "missing"].includes(old.outcome)) throw new Problem("old_link", oldText(work.ws, entry.file, old.outcome));
    if (old.outcome === "choose" && !options.replace && !options.keep) throw new Problem("old_link", oldText(work.ws, entry.file, old.outcome));
    const { item } = server;
    this.versions.set(item.id, Promise.resolve(server));
    const base = { id: item.id, kind: item.kind, version: item.version, collectionId: item.collectionId, updatedAt: item.updatedAt, targets: [target], unconfirmed: true as const };
    if (options.keep) await work.notFilled([target], null);
    // What 4.x left there is the base: the pull may replace that file and no other one. 4.x did not record the execute bit, so the one that is here is no change
    const main = item.files.find((f) => f.path === "SKILL.md") ?? item.files[0];
    const known = (o: Old): Tracked[] => (o.outcome === "pull" ? [withLocal({ ...main, executable: work.ws.root.read(o.entry.file)?.executable ?? false }, sha256(o.disk!))] : []);
    const bases = new Map([old, ...more].map((o) => [o.target!, known(o)]));
    const targets = [...bases.keys()];
    await this.add(item.id, { ...base, targets, files: known(old), ...(entry.variables && { filled: [target] }) }, targets, targets, found, { fresh: true, bases, main: entry.file });
  }
  /** `--keep` takes a link of version 4 only when it is the one copy of its item, and nothing else is asked for. Then there is one base and one place, and nothing can be left out without a word. */
  private async alone({ entry, outcome, server, target }: Old): Promise<void> {
    const { work, options } = this;
    if (!server || target === undefined || outcome === "settle") return;
    const { item } = server;
    const pullAt = (at: string) => work.ws.command("pull", { at, keep: true });
    const link = work.entries.find((e) => e.id === item.id);
    const old = (await work.old((e) => newIdOf(e.id) === item.id)).flatMap((o) => (o.target === undefined || o.outcome === "missing" ? [] : [o.target]));
    if (outcome === "missing") throw this.mainGone(item, entry.file, target);
    const others = link ? old : old.filter((t) => !samePlace(t, target));
    if (others.length) {
      const first = link?.targets[0] ?? target;
      throw new Problem("usage", line`${item.name} is here more than once, at ${listed([...(link?.targets ?? [target]), ...others])}, and --keep takes a link of version 4 only when it is the one copy. Nothing was changed. Move ${listed(others)} to a folder that no agent reads, and run ${pullAt(first)}. Then ${this.command(item, { to: others })} writes the item there again, and you can copy your changes back.`);
    }
    const isElsewhere = options.to?.some((typed) => !samePlace(work.ws.inside(typed), target));
    if (isElsewhere || options.agent || options.values) {
      throw new Problem("usage", line`${target} is linked by version 4, and --keep cannot be used together with another place, --for or --vars. Nothing was changed. First run ${pullAt(target)}. Then run ${this.command(item, { ...this.given, to: options.to?.filter((typed) => !samePlace(work.ws.inside(typed), target)).map((typed) => work.ws.inside(typed)) ?? [], for: options.agent })}.`);
    }
  }
  private mainGone(item: Item, file: string, target: string): Problem {
    return new Problem("missing", line`${item.name}: ${file} is gone, so there is nothing to keep. Get it back with ${this.command(item, { to: [target] })}.`);
  }
  /** `--keep` cannot tell which files belong together when a name has two spellings, and what it did would depend on the disk. */
  private twoSpellings({ item, files, targets, entry }: Job, names: Spelled[]): Problem {
    const sides = names.map(({ linked, server, here }) => [
      ...(linked !== null && linked === server ? [line`${linked} in the link and on the server`] : [
        ...(linked !== null ? [line`${linked} in the link`] : []),
        ...(server !== null ? [line`${server} on the server`] : linked !== null ? [line`gone on the server`] : []),
      ]),
      ...(here.length ? [line`${listed(here)} here`] : []),
    ].join(", "));
    const all = line`${item.name}: --keep needs one spelling of every name, and these differ only in capitals or in how an accent is stored: ${sides.slice(0, 12).join("; ")}${sides.length > 12 ? ` and ${sides.length - 12} more` : ""}. Nothing was changed.`;
    const isOnlyHere = names.every((n) => n.server !== null && n.here.length === 1 && (n.linked === null || n.linked === n.server));
    const again = this.command(item, { ...placesNow({ targets }, { item, files }), replace: entry !== null && serverState(entry, item) === "older" });
    return new Problem("names_differ", isOnlyHere
      ? line`${all} Only the names here are different. Rename them to the ones of the server, and run the same command again. If you want your spelling, rename them once more after that, and push.`
      : line`${all} To go on, look at your changes with ${this.work.ws.command("diff", { at: targets[0] })}, and move ${listed(targets)} to a folder that no agent reads. Then run ${again}, copy your changes back under the names of the server, and push.`, { names });
  }
  private needsValues({ item, files }: { item: Item; files: FileContent[] }, targets: string[]): Problem {
    const now = placesNow({ targets }, { item, files });
    return new Problem("filled", line`${item.name} was written at ${listed(targets)} with values of your own.${now.yes ? ` The skill is called ${skillName(files)!} now, so it needs another folder.` : ""} To fill them in again, run ${this.command(item, { ...now, vars: ["NAME=<value>"] })}. ${resetText(this.command(item, { ...now, replace: true }))}`);
  }
  private renamed({ item, files }: { item: Item; files: FileContent[] }, targets: string[], old: string[]): Problem {
    return new Problem("no_place", line`The skill ${item.name} is called ${skillName(files)!} now, so it can no longer be at ${listed(old)}. Nothing was changed. To link it at its new place, run ${this.command(item, { ...this.given, ...placesNow({ targets }, { item, files }) })}. The files that are here stay.`);
  }

  private async add(
    id: string, entry: Entry | null, targets: string[], write: string[], found: Found | null,
    more: { places?: string[]; guessed?: boolean; mayReplace?: boolean; fresh?: boolean; leaves?: string[]; bases?: Job["bases"]; main?: string } = {}
  ): Promise<void> {
    const { item, files } = await this.version(id);
    if (entry) this.work.sameKind(item, entry);
    const { keep = false } = this.options;
    if (entry && !this.options.replace && !keep && serverState(entry, item) === "older") throw new Problem("conflict", await this.older(entry));
    const isFilled = this.work.holder(targets, entry) !== null;
    if (isFilled && !this.options.values && !this.options.replace) throw this.needsValues({ item, files }, targets);
    const skill = item.kind === "skill" ? skillName(files) : undefined;
    const old = targets.filter((t) => entry?.targets.includes(t) && skill !== undefined && t.split("/").at(-1) !== skill);
    if (old.length && !keep) throw this.renamed({ item, files }, targets, old);
    if (!keep) for (const target of targets) this.work.ws.check(item, files, target, skill);
    const reset = Boolean(this.options.replace) && !this.options.values && (isFilled || entry?.filled !== undefined);
    this.jobs.push({
      isFilled, reset, keep,
      item, files, entry, fresh: more.fresh ?? entry === null, targets, write: reset ? targets : write, guessed: more.guessed ?? false, unconfirmed: entry?.unconfirmed ?? false, mayReplace: more.mayReplace ?? entry === null, leaves: more.leaves ?? [], bases: more.bases, main: more.main,
      named: { item: found?.byId ?? false, places: more.places ?? [], version: found?.version !== undefined },
    });
  }

  /** Links to the current version, and takes from it what was not changed here. The next push saves the rest on top of it. */
  private async keep(entry: Entry, found: Found | null): Promise<void> {
    await this.work.notFilled(entry.targets, entry);
    await this.add(entry.id, entry, entry.targets, entry.targets, found, { places: this.options.to?.map((typed) => this.work.ws.inside(typed)) });
  }
  /** Where the files that `--keep` writes and removes may lie. A skill needs the folder with the name that its SKILL.md has after the pull, and that can be the one from here. */
  private checkKept({ item, files, targets }: Job, target: string, { writes, removals }: Plan, isMainKept: boolean): void {
    const folder = target.split("/").at(-1);
    const skill = item.kind !== "skill" ? undefined : skillName(isMainKept ? this.work.readAt(item.kind, target, ["SKILL.md"]) : files) ?? folder;
    if (!isMainKept && skill !== undefined && skill !== folder) throw this.renamed({ item, files }, targets, [target]);
    const removed = removals.map((r) => ({ path: item.kind === "skill" ? r.path.slice(target.length + 1) : r.path }));
    this.work.ws.check(item, [...files.filter((f) => writes.some((w) => w.data === f.data)), ...removed], target, skill);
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
      const link = work.linkAt(target);
      if (link) return [{ id: link.entry.id, target: link.target }];
      const [old] = await work.old((e) => samePlace(e.file, target) || samePlace(e.file, `${target}/SKILL.md`));
      if (old && this.options.keep) await this.alone(old);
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
    await api.collection(id).catch((error) => { throw isProblem(error, "not_found") ? this.work.notShown(id) : error; });
    return this.chosen(await api.items({ collection: id }));
  }
  /** With `-g` a collection gives only skills and agents. Instructions go there when the person names the item. */
  private chosen(items: Summary[]): Found[] {
    const { ws } = this.work;
    const wanted = items.filter((i) => ws.place === "project" || i.kind === "skill" || (i.kind === "agent" && this.options.agent !== undefined));
    if (items.length && !wanted.length) throw new Problem("no_place", line`Nothing in this collection goes to the home folder by itself. Name the item, and the agent with --for.`);
    if (!items.length) this.work.tell(line`The collection is empty.`);
    if (wanted.length < items.length) this.work.tell(line`${count(items.length - wanted.length, "item is", "items are")} left out. With -g, a collection installs only its skills, and its agents if you use --for.`);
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
    const keptLines: Line[] = [];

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
      const spelled = job.keep ? spelledAt(ws.root, item.kind, write, (target) => job.bases?.get(target) ?? entry!.files, next) : [];
      if (spelled.length) throw this.twoSpellings(job, spelled);
      const isOlder = entry !== null && serverState(entry, item) === "older";
      // It was here when the command began. The base of a file that differs is empty, so it would come back as a new one
      if (job.keep && job.main !== undefined && !ws.root.look(job.main).file) throw this.mainGone(item, job.main, write[0]);
      const parts = job.keep ? write.map((target) => keepAt(ws.root, item.kind, target, job.bases?.get(target) ?? entry!.files, files, next, isOlder)) : null;
      if (parts?.every((p) => p.isMissing)) throw new Problem("missing", line`${item.name}: every file is gone from ${listed(write)}, so there is nothing to keep. Get them back with ${this.command(item, { ...placesNow({ targets: write }, job), replace: isOlder })}.`);
      const left = parts?.flatMap((p) => p.kept) ?? [];
      // A new place of a linked item holds nothing that the link covers
      const plans = write.map((target, i) => changes.add(item.kind, target, parts?.[i].base ?? job.bases?.get(target) ?? (entry?.targets.includes(target) ? entry.files : []), parts?.[i].files ?? files, parts?.[i].next ?? next, job.isFilled ? line`move it to another place` : line`keep your files for the next push with ${ws.command("pull", { at: target, keep: true })}`, Boolean(options.replace)));
      parts?.forEach((p, i) => this.checkKept(job, write[i], plans[i], p.kept.some((k) => k.path === `${write[i]}/SKILL.md`)));
      const written = plans.flatMap((p) => p.writes.map((w) => w.path));
      const removes = plans.flatMap((p) => p.removals.map((r) => r.path));
      const replaces = plans.flatMap((p) => p.replaces);
      const gone = plans.flatMap((p) => p.deletes);
      const bits = plans.flatMap((p) => p.bits);
      if (bits.length) work.tell(line`  This changes the execute permission of ${listed(bits)}.`);
      const fresh = files.filter((file) => plans.some((p) => p.writes.some((w) => w.data === file.data)));
      const isValued = next.some((f) => f.local !== undefined);
      const filled = isValued ? [...new Set([...(entry?.filled ?? []), ...targets])] : entry?.filled;
      const isWork = written.length > 0 || removes.length > 0;
      const isNamed = (t: string) => named.item && named.places.some((n) => samePlace(n, t));
      const title = titleOf(item, item.version);
      const about: Line[] = [];
      // How a script agrees: the whole command, with all that it needs
      const asked = question.about.length;
      const agree: Parameters<Pull["command"]>[1] = { ...this.given, keep: job.keep, to: job.write, exact: named.version };

      if (isWork) {
        const agreed = write.map((t) => work.approval(item.id, t));
        // The place came with the repository, and nobody here said yes to it
        const unknown = entry && !job.unconfirmed ? write.filter((t, i) => [...entry.targets, ...detached].includes(t) && !agreed[i].receive && !isNamed(t)) : [];
        const changes = agreed.map((a) => changeOf(a.agreed ?? null, item.version));
        const change = changes.find((c) => c === "first") ?? changes.find((c) => c === "newer") ?? "none";
        const groups = new Set(write.flatMap((t) => files.map((f) => ws.what(item.kind, placeOf(item.kind, t, f.path), skill)!)));
        const consent = [...groups].map((group) => consentFor({ mine, kind: item.kind, group, change, exact: named.version && Boolean(options.allowCommands) }));
        // Someone who agrees to files of others sees all of them, not only the new ones
        about.push(line`${title}${mine ? "" : `, from someone else on ${session.origin}`}, to ${listed(write)}:`, ...describe(item.kind, consent.includes("ask") ? files : fresh).lines);
        if (unknown.length) question.need(line`  ${title} is linked in the tracking file of this folder. You have not allowed writes to ${listed(unknown)} on this machine yet.`);
        agree.to = [...new Set([...job.write, ...unknown])];
        if (consent.includes("ask")) {
          question.need(line`  ${title} belongs to someone else, and agents run or follow files in that place.${change === "newer" ? " You agreed to another version of it." : ""}`);
          Object.assign(agree, { exact: true, "allow-commands": true });
        }
        if (job.unconfirmed) question.need(line`  ${title} was linked by version 4. This is the first write from that link.`);
        if (job.guessed) question.need(line`  The server does not say where ${title} goes. ${listed(write)} is a guess. Use --to for another place.`);
        if (replaces.length) {
          agree.replace = true;
          if (!options.replace && !job.mayReplace) throw new Problem("conflict", line`${item.name}: this pull would replace ${fileList(replaces)}, and the link does not cover what is in there. Nothing was changed. To replace, run ${this.command(item, agree)}.`);
          ask(line`  This replaces files that are here already: ${listed(replaces)}.`, options.replace === true);
        }
        // The link covers a file with values, so it is not among the ones above
        const valued = job.reset && options.replace === "ask" ? plans.flatMap((p) => p.writes).filter((w) => w.before !== null && !replaces.includes(w.path)).map((w) => w.path) : [];
        if (valued.length) {
          agree.replace = true;
          question.need(line`  This removes the values that were filled in here. The server's files replace ${listed(valued)}.`);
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
        id: item.id, targets: isWork || (job.fresh && !job.keep) ? job.write : job.write.filter(isNamed),
        approval: { receive: true, ...(mine && !job.keep && (job.fresh || !entry) && { send: true as const }), ...(!mine && isWork && { agreed: item.version }) },
      });
      results.push({ id: item.id, name: item.name, kind: item.kind, version: item.version, targets, result: left.length ? "kept" : job.fresh ? "installed" : isWork ? "updated" : "unchanged", written, removed: removes });
      if (left.length) keptLines.push(line`Left as they are here: ${listed(left.map((k) => line`${k.path}${k.isGone ? " (deleted)" : ""}`))}.`);
      const both = left.filter((k) => k.both).map((k) => k.path);
      const at = parts?.findIndex((p) => p.kept.some((k) => k.both)) ?? -1;
      const unsure = entry && entry.targets.length > 1 ? write.filter((t, i) => parts?.[i].kept.length && !work.noted(entry).includes(t)) : [];
      if (unsure.length) keptLines.push(line`What was kept in ${listed(unsure)} may be out of date. Before you push it, look at it with ${ws.command("diff", { at: unsure[0] })}.`);
      if (both.length) keptLines.push(line`Changed on the server too: ${listed(both)}. ${unsure.length ? "A push of that" : "The next push"} replaces what the server has there.${unsure[0] === write[at] ? "" : line` To see the difference first, run ${ws.command("diff", { at: write[at] })}.`}`);
    }

    await question.settle(work, line`Write these files?`, shown);
    // Before the files, so that the same command finishes when it is stopped
    work.approve(answers);
    await work.write(after, { writes: changes.writes, removals: changes.removals, first, ...(reset.places.length && { reset }) }, () => {
      // What a copy has of its own was there with the version before too. With --keep that can be an old text, so a copy without a note gets none
      work.note(after, jobs.flatMap((j) => { const noted = j.entry ? work.noted(j.entry) : []; return j.write.filter((t) => noted.includes(t)); }));
      this.out.push(...results);
      keptLines.forEach((text) => work.tell(text));
    });
  }
}

const changedIn = (copies: Copy[]) => [...new Set(copies.flatMap((c) => c.states.filter((s) => s.state === "changed" || s.state === "missing").map((s) => s.path)))];
/** The copy that a pull most likely has to write: one that is gone or changed. */
const worst = (copies: Copy[]) => (copies.find((c) => c.states.every((s) => s.state === "missing")) ?? copies.find((c) => c.states.some((s) => s.state !== "unchanged")) ?? copies[0]).target;
