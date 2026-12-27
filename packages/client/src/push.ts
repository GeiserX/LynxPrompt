import { posix } from "node:path";
import { headOf, holdsSecret, LIMITS, mayInstall, pathKey, type FileContent, type FileEntry, type Kind } from "../../core/src";
import { isId, type Api, type Collection, type Item, type Summary } from "./api";
import { sha256 } from "./files";
import type { Context } from "./login";
import { skillName } from "./old";
import { samePlace } from "./places";
import { Changes, lossesAt } from "./plan";
import { checkFiles, isProblem, Problem } from "./problem";
import { commandText, count, line, listed, type Line } from "./text";
import { compare, decide, hasExecuteBit, localState, placeOf, seen, serverState, type Entry } from "./tracking";
import { conflictText, describe, entriesOf, fileList, mayBeOldText, olderText, oldText, Question, titleOf, Work, type Copy, type Where } from "./work";

export type PushOptions = Where & {
  /** Places that are linked, or new files and folders. None is everything that is linked and changed. */
  what?: string[];
  /** The item that a place belongs to, when no link says so. */
  item?: string;
  /** Id or name of the collection for something new. */
  collection?: string;
  note?: string;
  yes?: boolean;
};
export type Pushed = { id: string; name: string; kind: Kind; version: number; targets: string[]; result: "created" | "saved" | "unchanged"; sent: string[]; deleted: string[] };

/**
 * A push of several places that stopped, with what it had done until then.
 * `at` is the place that it stopped at. Nobody has to look for it to know that
 * something failed: it is thrown like every other `Problem`.
 */
export class PushStopped extends Problem {
  constructor(why: Problem, readonly at: string | null, readonly pushed: Pushed[], readonly refused: Problem[]) { super(why.code, why.line, why.details); }
}

export async function push(context: Context, options: PushOptions): Promise<{ pushed: Pushed[]; refused: Problem[] }> {
  const work = await Work.open(context, options);
  try {
    return await new Push(work, options).run();
  } finally {
    work.close();
  }
}

class Push {
  private readonly pushed: Pushed[] = [];
  private readonly refused: Problem[] = [];
  private readonly collections = new Map<string, Collection>();
  private at: string | null = null;
  constructor(private readonly work: Work, private readonly options: PushOptions) {}

  async run() {
    const { work, options } = this;
    if (!work.session.token) throw new Problem("sign_in_required", line`A push needs a login at ${work.session.origin}. Run ${commandText("login", { server: work.session.origin })}.`);
    const what = options.what ?? [];
    try {
      await this.all(what);
    } catch (error) {
      if (this.at === null || (what.length === 1 && !this.pushed.length)) throw error;
      const why = error instanceof Problem ? error : new Problem("internal", line`${error instanceof Error ? error.message : String(error)}.`);
      throw new PushStopped(why, this.at, this.pushed, this.refused);
    }
    return { pushed: this.pushed, refused: this.refused };
  }
  private async all(what: string[]): Promise<void> {
    const { work, options } = this;
    if (options.item !== undefined && what.length !== 1) throw new Problem("usage", line`--item says which item one place belongs to. Name exactly one place.`);
    if (!what.length) {
      for (const { outcome, entry } of await work.takeOver()) if (outcome === "choose" || outcome === "settle") this.refused.push(new Problem("old_link", oldText(work.ws, entry.file, outcome)));
      if (!work.entries.length && !this.refused.length) work.tell(line`Nothing is linked here. Name the folder of a skill, or a file, to push it for the first time.`);
      const now = await work.now(work.entries);
      work.note(work.entries);
      for (const entry of [...work.entries]) {
        this.at = entry.targets[0];
        await this.unless(() => this.linked(entry, now.get(entry.id) ?? null, null));
      }
      await work.write();
    } else {
      this.fitTogether(what);
      for (const typed of what) {
        this.at = typed;
        await this.unless(() => this.one(typed), what.length > 1);
      }
    }
  }
  /** Places that are new here, before the first one is saved: one tracking file has to hold all of them. */
  private fitTogether(what: string[]): void {
    const { ws, entries } = this.work;
    const fresh = new Map<string, string[]>();
    for (const typed of what) try {
      const t = this.targetOf(typed);
      if (ws.root.exists(t) && !entries.some((e) => e.targets.some((x) => samePlace(x, t)))) fresh.set(t, ws.root.isFolder(t) ? ws.root.list(t).files.map((f) => `${t}/${f}`) : [t]);
    } catch (error) {
      // What is wrong with it is said when its turn comes
      if (!(error instanceof Problem)) throw error;
    }
    this.work.noClash([...fresh].map(([id, paths]) => ({ id, paths })));
  }
  private targetOf(typed: string): string {
    return this.work.ws.inside(typed).replace(/\/SKILL\.md$/, "");
  }
  /** One item that is refused does not keep the others from being saved. */
  private async unless(work: () => Promise<void>, goOn = true): Promise<void> {
    try {
      await work();
    } catch (error) {
      if (!goOn || !(error instanceof Problem) || ["network", "invalid_credential", "stopped", "rate_limited", "settings"].includes(error.code)) throw error;
      // The server does not know the place that its answer is about
      const at = this.at!;
      this.refused.push(new Problem(error.code, error.line.includes(at) ? error.line : line`${at}: ${error.line}`, { ...error.details, target: at }));
    }
  }

  private async one(typed: string): Promise<void> {
    const { work, options } = this;
    const target = this.targetOf(typed);
    const linked = () => work.entries.find((e) => e.targets.some((t) => samePlace(t, target)));
    if (!linked() && options.item === undefined) {
      const [old] = await work.takeOver((e) => samePlace(e.file, target) || samePlace(e.file, `${target}/SKILL.md`));
      if (old && !old.link && !["gone", "retired", "ignored", "no_place"].includes(old.outcome)) throw new Problem("old_link", oldText(work.ws, old.entry.file, old.outcome));
    }
    const entry = linked();
    if (entry && (options.item === undefined || options.item === entry.id)) {
      if (options.collection !== undefined) throw new Problem("usage", line`${target} is linked already, so --collection cannot be used here. To move the item to another collection, open its web page.`);
      return this.linked(entry, (await work.now([entry])).get(entry.id) ?? null, target);
    }
    if (entry) throw new Problem("linked", line`${target} is linked to the item ${entry.id}, not to ${options.item!}.`);
    return this.fresh(target);
  }

  // ---- something that is linked

  private async linked(entry: Entry, now: Summary | null, named: string | null): Promise<void> {
    const { work, options } = this;
    const { copies, local, only } = work.state(entry, true);
    // The one copy with changes is the one to send. A copy that is gone is no change, and one that may hold an older version has to be named
    const odd = named === null && only && localState([only.states], true) !== "missing" ? only : null;
    const sent = odd && work.noted(entry).includes(odd.target) ? odd : null;
    let copy = copies.find((c) => named !== null && samePlace(c.target, named)) ?? sent ?? copies[0];
    const where = entry.targets[0];
    const stays = (next: Item) => lossesAt(work.ws.root, entry, next.files).stays;
    const todo = decide("push", sent ? "changed" : local, serverState(entry, now), named !== null);
    if (todo !== "nothing" && todo !== "refuse gone") await work.notFilled(entry.targets, entry);
    switch (todo) {
      case "nothing":
        if (named !== null) this.pushed.push({ id: entry.id, name: now!.name, kind: entry.kind, version: entry.version, targets: entry.targets, result: "unchanged", sent: [], deleted: [] });
        return;
      case "refuse gone": throw new Problem("not_found", line`${where}: ${work.session.origin} does not show this item to you. It may be deleted, or it belongs to another account.`);
      case "refuse missing": throw new Problem("missing", line`${where}: every file is gone. That is not taken as a deletion. Get them back with ${work.ws.command("pull", { what: [entry.id], to: entry.targets })}, or remove the entry ${entry.id} from ${work.ws.tracking}.`);
      case "refuse copies": {
        const done = serverState(entry, now) === "newer" && (await this.alreadySaved(entry, copies));
        if (done) {
          copy = done;
          break;
        }
        if (odd) throw new Problem("copies_differ", line`${now!.name}: ${mayBeOldText(work.ws, entry, odd)} To send it as it is, run ${this.command(odd.target, entry.id)}.`);
        throw new Problem("copies_differ", line`${now!.name}: the copies ${listed(entry.targets)} differ. Name the one that is right: ${this.command(changedCopy(copies), entry.id)}.`);
      }
      case "refuse older": throw new Problem("conflict", olderText(work.ws, now!, entry, stays(await work.api.item(entry.id))));
      case "refuse": {
        // An earlier push may have ended after the server had saved: then the server has these files, and the rest here is still to do
        const current = await work.api.version(entry.id);
        if (sameFiles(this.wanted(entry, copy), current.item.files)) break;
        throw new Problem("conflict", conflictText(work.ws, entry, current, copy.states.filter((s) => s.state !== "unchanged").map((s) => s.path), stays(current.item), copy.target, only?.target === copy.target && !work.noted(entry).includes(copy.target)));
      }
    }
    await this.save(entry, copy, copies, { byHand: named !== null && options.item === entry.id, base: null });
  }

  /** The copy that an earlier push has saved, when that push ended before all other copies were written. Null when a copy here has something of its own. */
  private async alreadySaved(entry: Entry, copies: Copy[]): Promise<Copy | null> {
    const { files } = await this.work.api.item(entry.id);
    const { replaces, stays } = lossesAt(this.work.ws.root, entry, files);
    const isGone = copies.some((c) => c.states.some((s) => s.state === "missing" && files.some((f) => f.path === s.path)));
    if (replaces.length || stays.length || isGone) return null;
    return copies.find((c) => c.states.some((s) => s.state !== "unchanged") && sameFiles(this.wanted(entry, c), files)) ?? null;
  }

  /** The command that a person types to go on with a place. A note that looks like a secret is not repeated. */
  private command(at: string, item?: string, yes = this.options.yes): Line {
    const { note, collection } = this.options;
    return this.work.ws.command("push", { at, item, collection: item === undefined ? collection : undefined, note: note !== undefined && holdsSecret(note) ? "<note>" : note, yes });
  }
  /** The files that the version has after the push. On Windows the recorded execute bits stay. */
  private wanted(entry: Entry, copy: Copy): FileEntry[] {
    const states = new Map(copy.states.map((s) => [s.path, s.state]));
    return entriesOf(copy.files).map((file) => {
      const known = entry.files.find((f) => f.path === file.path) ?? entry.files.find((f) => pathKey(f.path) === pathKey(file.path));
      if (known && states.get(file.path) === "unchanged") return { path: known.path, size: known.size, sha256: known.sha256, executable: known.executable };
      return hasExecuteBit ? file : { ...file, executable: known?.executable ?? false };
    });
  }

  private async save(entry: Entry, copy: Copy, copies: Copy[], more: { byHand: boolean; base: Line | null }): Promise<void> {
    const { work, options } = this;
    const { ws, api } = work;
    const item = await api.item(entry.id);
    work.sameKind(item, entry);
    if (!item.mine) throw new Problem("not_yours", line`${item.name} belongs to someone else, so it cannot be saved. Make a copy of your own under another name.`);
    const wanted = this.wanted(entry, copy);
    // The server may have the files of this copy already, from a push that ended before it was done here
    if (!sameFiles(wanted, item.files)) {
      if (item.version !== entry.version) throw new Problem("conflict", line`${item.name} was changed on the server just now. Run the command again.`);
      if (!sameFiles(plain(entry.files), item.files)) throw new Problem("conflict", line`${item.name}: version ${item.version} on the server is not the version ${item.version} that this folder knows. Compare with ${ws.command("diff", { at: copy.target })}. Then ${ws.command("pull", { at: copy.target, keep: true })} takes from the server what was not changed here, and the next push saves the rest on top of it.`);
    }
    const files = this.whole(item, copy, wanted);
    const skill = item.kind === "skill" ? skillName(files) : undefined;
    for (const target of entry.targets) ws.check(item, files, target, skill);
    const old = new Map(item.files.map((f) => [f.path, f]));
    const send = files.filter((f) => !old.has(f.path) || !sameFiles([wanted.find((w) => w.path === f.path)!], [old.get(f.path)!]));
    const deleted = item.files.map((f) => f.path).filter((path) => !files.some((f) => f.path === path));
    const isSent = send.length > 0 || deleted.length > 0;
    const renamed = deleted.filter((path) => files.some((f) => pathKey(f.path) === pathKey(path)));
    const gone = deleted.filter((path) => !renamed.includes(path));

    // The other copies get what is saved
    const changes = new Changes(ws.root);
    const next = files.map((f) => ({ path: f.path, size: f.data.length, sha256: sha256(f.data), executable: f.executable }));
    const plans = copies.filter((c) => c !== copy).map((c) => ({ target: c.target, ...changes.add(entry.kind, c.target, entry.files, files, next, line`push that copy with ${this.command(c.target, item.id)}`, true) }));
    const updated = plans.flatMap((p) => p.writes.map((w) => w.path));
    const touched = plans.filter((p) => p.writes.length || p.removals.length).map((p) => p.target);

    const question = new Question();
    // How a script agrees: the whole command, with all that it needs
    let id = options.item;
    const { lines, findings } = describe(item.kind, send);
    const about = [
      isSent ? line`${titleOf(item)}, on top of version ${item.version}, from ${copy.target} to ${work.session.origin}:` : line`${titleOf(item)}: the server has the files of ${copy.target} already.`,
      ...lines, ...renamed.map((path) => line`    ${path} is renamed to ${files.find((f) => pathKey(f.path) === pathKey(path))!.path}`), ...(more.base ? [more.base] : []),
    ];
    const others = updated.length ? [line`  Written in the other copies: ${listed(updated)}.`] : [];
    const collection = await this.collection(item.collectionId);
    if (isSent) this.notPublic(collection, item.name);
    if (item.collectionId !== entry.collectionId) question.need(line`  It was moved to the collection ${collection.name} since this folder read it last.`);
    if (more.base) question.need([]);
    if (isSent && !entry.unconfirmed && !more.byHand && !work.approval(item.id, copy.target).send) {
      question.need(line`  ${titleOf(item)} is linked in the tracking file of this folder. You have not allowed sending ${copy.target} there from this machine yet.`, true);
      id = item.id;
    }
    const unknown = touched.filter((target) => !work.approval(item.id, target).receive);
    if (unknown.length && !entry.unconfirmed) question.need(line`  The tracking file also links ${listed(unknown)}. You have not allowed writes there on this machine yet.`, true);
    if (entry.unconfirmed) question.need(line`  It was linked by version 4. This is the first push from that link.`, true);
    if (gone.length) question.need(line`  Deleted here, so the new version will not have ${gone.length === 1 ? "it" : "them"}: ${listed(gone)}.`);
    this.secrets(question, findings);
    const added = send.filter((f) => !old.has(f.path) && !renamed.some((path) => pathKey(path) === pathKey(f.path)));
    const [replaces, bits, deletes] = [plans.flatMap((p) => p.replaces), plans.flatMap((p) => p.bits), plans.flatMap((p) => p.deletes)];
    if (replaces.length) question.need(line`  After that, this replaces your own files in the other copies: ${listed(replaces)}.`);
    if (bits.length) question.need(line`  After that, this changes the execute permission in the other copies: ${listed(bits)}.`);
    if (deletes.length) question.need(line`  After that, this deletes in the other copies: ${listed(deletes)}.`);
    this.leftOut(copy);
    const names = new Set(next.map((f) => f.path));
    const stay = copies.flatMap((c) => c.files.filter((f) => c !== copy && !names.has(f.path)).map((f) => placeOf(entry.kind, c.target, f.path)))
      .filter((path) => !plans.some((p) => p.removals.some((r) => r.path === path) || p.writes.some((w) => w.from === path)));
    if (stay.length) work.tell(line`Only in the other copies, and not in the new version: ${fileList(stay)}. ${stay.length === 1 ? "It stays" : "They stay"} there.`);
    // Only a pull agrees that this machine writes to a place. It also replaces there what this push would replace
    const first = unknown.length ? line`${ws.command("pull", { what: [item.id], to: unknown, replace: replaces.length > 0, yes: deletes.length > 0 })}, and then ` : line``;
    question.without.push(entry.unconfirmed ? line`Run this command in a terminal once, because a link of version 4 needs a yes.` : line`To agree, run ${first}${this.command(copy.target, id, options.yes || question.yes)}.`);
    await question.settle(work, isSent ? line`Save it?` : line`Bring the other copies up to date?`, [...about, ...others], options.yes, [...(added.length ? [line`New in ${titleOf(item)}, from ${copy.target}:`, ...describe(item.kind, added).lines] : []), ...others]);

    const main = send.find((f) => old.has(f.path) && (f.path === "SKILL.md" || item.kind === "agent"));
    const before = main && textsOf((await api.version(item.id)).files.find((f) => f.path === main.path) ?? main);
    if (isSent) await work.maySend(entry.targets, entry, files.map((f) => placeOf(entry.kind, copy.target, f.path)));
    const { item: saved, created } = isSent
      ? await api.save(item.id, { baseVersion: item.version, baseCollectionId: item.collectionId }, { files: send, deleted, ...(options.note !== undefined && { note: options.note }) }, wanted).catch((e) => this.explain(e))
      : { item, created: false };
    const final = main && before ? await follow(work, saved, before, textsOf(main)) : saved;

    const { unconfirmed: _, ...kept } = entry;
    const local = new Map(entry.files.filter((f) => f.local !== undefined).map((f) => [f.path, f]));
    const after: Entry = {
      ...kept, version: final.version, collectionId: final.collectionId, updatedAt: final.updatedAt,
      files: final.files.map((f) => (local.get(f.path)?.sha256 === f.sha256 ? { ...f, local: local.get(f.path)!.local } : f)),
    };
    await this.record(after, final.name, line`Then run the same push again.`, changes, () => {
      work.note([after], [copy.target, ...work.noted(entry)]);
      work.approve([
        ...(isSent ? [{ id: item.id, targets: [copy.target], approval: { send: true as const, ...(more.byHand && { receive: true as const }) } }] : []),
        { id: item.id, targets: touched, approval: { receive: true } },
      ]);
      this.pushed.push({ id: item.id, name: final.name, kind: item.kind, version: final.version, targets: entry.targets, result: created ? "saved" : "unchanged", sent: send.map((f) => f.path), deleted });
    });
  }

  /** The link after a save. When it cannot be written, the save still counts, and `again` says how the person makes the link. */
  private async record(entry: Entry, name: string, again: Line, changes: Changes | null, done: () => void): Promise<void> {
    try {
      await this.work.write([entry], changes ?? undefined, done);
    } catch (error) {
      if (!(error instanceof Problem) || error.code === "stopped") throw error;
      throw new Problem(error.code, line`${name} is saved as version ${entry.version}, but this folder could not be brought up to date. ${error.line} ${again}`, { ...error.details, saved: { id: entry.id, name, version: entry.version } });
    }
  }

  // ---- something new

  private async fresh(target: string): Promise<void> {
    const { work, options } = this;
    const { ws, api, session } = work;
    const isSkill = ws.root.isFolder(target);
    if (!isSkill && !ws.root.exists(target)) throw new Problem("missing", line`${target} does not exist.`);
    const { files: names, junk } = isSkill ? ws.root.list(target) : { files: [posix.basename(target)], junk: [] };
    const files = work.readAt(isSkill ? "skill" : "instructions", target, names);
    const skill = isSkill ? skillName(files) : undefined;
    const kind = isSkill ? "skill" : ws.kindAt(target);
    if (isSkill && !names.includes("SKILL.md")) throw new Problem("kind_refused", line`${target} has no SKILL.md, so it is not the folder of a skill. Name the folder of one skill, or a file.`);
    if (!kind) throw new Problem("no_place", line`${target} is not a place that an agent reads, so it cannot be linked. Move it to one, for example AGENTS.md or .claude/agents/, or upload it on the web page ${session.origin}/new.`);
    checkFiles(target, kind, files);
    if (isSkill && ws.what("skill", `${target}/SKILL.md`, skill) === null) {
      throw new Problem("no_place", target.split("/").at(-1) === skill
        ? line`${target} is not a place where agents look for skills, so it cannot be linked. Move it to .agents/skills/${skill!}, or upload it on the web page ${session.origin}/new.`
        : line`SKILL.md says that the skill is called ${skill!}, and its folder is ${target.split("/").at(-1)!}. Give both the same name.`);
    }
    const targets = [target, ...this.twins(target, kind, skill, files)];
    const copy: Copy = { target, files, junk, states: [] };
    work.noClash([{ id: options.item ?? target, paths: targets.flatMap((t) => files.map((f) => placeOf(kind, t, f.path))) }]);
    await work.notFilled(targets, work.entries.find((e) => e.id === options.item) ?? null);
    if (options.item !== undefined) return this.adopt(options.item, kind, targets, copy);

    const collection = options.collection === undefined ? await this.personal() : await this.collectionCalled(options.collection);
    this.notPublic(collection, target);
    const head = textsOf(files.find((f) => f.path === "SKILL.md") ?? files[0]);
    const question = new Question();
    const { lines, findings } = describe(kind, files);
    const name = skill ?? files[0].path;
    const twin = (await api.items({ collection: collection.id, q: name, kind })).find((i) => i.name === name);
    if (twin) question.need(line`  ${collection.name} has an item called ${name} already (${twin.id}). To save on top of it, run ${this.command(target, twin.id, false)}.`);
    this.secrets(question, findings);
    this.leftOut(copy);
    question.without.push(line`To agree, run ${this.command(target, undefined, true)}.`);
    const about = [line`${name} (${kind}), from ${target} to the collection ${collection.name} on ${session.origin}:`, ...lines];
    await question.settle(work, line`Save it as a new item?`, about, options.yes, about);
    const folder = posix.dirname(target).replace(/^~\/?/, "").replace(/^\.$/, "");
    const placed = kind !== "skill" && mayInstall("project", kind, posix.join(folder, files[0].path)) ? { repositoryPath: folder } : {};
    await work.maySend(targets, null, files.map((f) => placeOf(kind, target, f.path)));
    let item: Item;
    try {
      item = await api.create({ collectionId: collection.id, kind, ...(kind !== "mcp" && kind !== "instructions" && head.description !== undefined && { description: head.description }), ...placed, ...(options.note !== undefined && { note: options.note }) }, files);
    } catch (error) {
      if (error instanceof Problem && error.details.unknown) throw new Problem(error.code, line`${error.line} If it is there, link it with ${this.command(target, "<id>")}.`, error.details);
      return this.explain(error);
    }
    if (!sameFiles(item.files, entriesOf(files))) throw new Problem("answer_refused", line`The files that ${session.origin} saved are not the ones that were sent. Look at the item ${item.id} there.`);
    const entry: Entry = { id: item.id, kind, version: item.version, collectionId: item.collectionId, updatedAt: item.updatedAt, targets, files: item.files };
    // The same push again would make a second item
    await this.record(entry, item.name, line`Then link it with ${this.command(target, item.id)}.`, null, () => {
      work.approve([{ id: item.id, targets, approval: { send: true, receive: true } }]);
      work.note([entry]);
      this.pushed.push({ id: item.id, name: item.name, kind, version: item.version, targets, result: "created", sent: files.map((f) => f.path), deleted: [] });
    });
  }

  /** The other usual place of a skill, when it holds the same files. */
  private twins(target: string, kind: Kind, skill: string | undefined, files: FileContent[]): string[] {
    const { ws } = this.work;
    if (kind !== "skill") return [];
    const pair = [".agents/skills/", ".claude/skills/"].map((p) => `${ws.place === "project" ? "" : "~/"}${p}${skill}`);
    const other = pair.includes(target) && pair.find((p) => p !== target);
    if (!other || !ws.root.isFolder(other) || this.work.entries.some((e) => e.targets.includes(other))) return [];
    const there = this.work.readAt("skill", other, ws.root.list(other).files);
    if (this.work.holder([other], null)) {
      this.work.tell(line`${other} may hold values that were filled in, so it is not linked.`);
      return [];
    }
    if (JSON.stringify(seen(there)) === JSON.stringify(seen(files))) return [other];
    this.work.tell(line`${other} holds different files, so it is not linked.`);
    return [];
  }

  /** Links a place to an item that exists, and saves on top of its current version. */
  private async adopt(id: string, kind: Kind, targets: string[], copy: Copy): Promise<void> {
    const { work } = this;
    const item = await work.api.item(id);
    if (item.kind !== kind) throw new Problem("kind_refused", line`${item.name} is of the kind ${item.kind}, and ${copy.target} is of the kind ${kind}. The kind of an item never changes.`);
    const before = work.entries.find((e) => e.id === id);
    // Places that are gone, such as the folder of a skill before it was renamed, are left behind
    const kept = before?.targets.filter((t) => !targets.includes(t) && work.copies({ ...before, targets: [t] }, false)[0].files.length > 0) ?? [];
    if (kept.length) throw new Problem("linked", line`${item.name} is linked at ${listed(kept)} already. Name that place, or remove it first.`);
    const entry: Entry = { id, kind, version: item.version, collectionId: item.collectionId, updatedAt: item.updatedAt, targets, files: item.files, ...(before?.filled && { filled: before.filled }) };
    const again = { ...copy, states: compare(entry.files, seen(copy.files)) };
    const known = before?.version === item.version;
    const changed = again.states.filter((s) => s.state !== "unchanged");
    await this.save(entry, again, [again], {
      byHand: true,
      base: known || !changed.length ? null : line`  This folder never had version ${item.version}. These files here differ from it: ${listed(changed.map((s) => `${s.path} (${s.state})`))}.`,
    });
  }

  // ---- shared

  /** The files as they will be saved, after the rules that the server has too. */
  private whole(item: Item, copy: Copy, wanted: FileEntry[]): FileContent[] {
    const files = copy.files.map((f) => ({ ...f, executable: wanted.find((w) => w.path === f.path)!.executable }));
    checkFiles(copy.target, item.kind, files);
    return files;
  }
  private secrets(question: Question, findings: { path: string; line: number | null; fact: string }[]): void {
    const found = findings.filter((f) => f.fact === "secret_like_text");
    if (found.length) question.need(line`  ${count(found.length, "line looks", "lines look")} like a secret: ${listed(found.map((f) => `${f.path}:${f.line}`))}.`);
    const names = findings.filter((f) => f.fact === "secret_file_name");
    if (names.length) question.need(line`  ${count(names.length, "file has a name", "files have names")} that usually ${names.length === 1 ? "means" : "mean"} a password or key: ${listed(names.map((f) => f.path))}. Take ${names.length === 1 ? "it" : "them"} out of the folder if not everyone who reads the item may have ${names.length === 1 ? "it" : "them"}.`);
    if (this.options.note !== undefined && holdsSecret(this.options.note)) question.need(line`  The note looks like a secret.`);
  }
  private leftOut(copy: Copy): void {
    if (copy.junk.length) this.work.tell(line`Left out, because the system, git or a command that was stopped made them: ${fileList(copy.junk.map((p) => `${copy.target}/${p}`))}.`);
  }
  private async collection(id: string): Promise<Collection> {
    if (!this.collections.has(id)) this.collections.set(id, await this.work.api.collection(id));
    return this.collections.get(id)!;
  }
  private notPublic(collection: Collection, what: string): void {
    if (collection.public) throw new Problem("public_collection", line`${what} was not sent: everyone can read the collection ${collection.name}. A change there needs a review in the browser: ${this.work.session.origin}/c/${collection.id}.`);
  }
  private async personal(): Promise<Collection> {
    const me = await this.work.api.me();
    if (me.actor === "token" && me.collectionId) return this.collection(me.collectionId);
    const personal = (await this.work.api.collections()).find((c) => c.personal);
    if (!personal) throw new Problem("not_found", line`This login does not see your personal collection. Name one with --collection.`);
    return personal;
  }
  private async collectionCalled(typed: string): Promise<Collection> {
    const all = await this.work.api.collections();
    const hits = all.filter((c) => (isId(typed) && c.id === typed) || c.name === typed);
    if (hits.length === 1) return hits[0];
    throw new Problem(hits.length ? "ambiguous" : "not_found", hits.length
      ? line`${hits.length} collections are called ${typed}. Name one by its id: ${listed(hits.map((c) => c.id))}.`
      : line`This login sees no collection called ${typed}. It sees ${listed(all.map((c) => c.name))}.`);
  }
  /** A 404 on a write also means that the login may only read. */
  private async explain(error: unknown): Promise<never> {
    if (isProblem(error, "not_found")) {
      const me = await this.work.api.me().catch(() => null);
      // `login` refuses while the variable is set, so it is no step then
      if (me?.actor === "token" && me.role === "read") throw new Problem("read_only", this.work.session.from === "environment"
        ? line`The token in LYNXPROMPT_TOKEN may only read. A push needs a token that may write in the variable.`
        : line`The login of this machine may only read. Run ${commandText("login", { server: this.work.session.origin })} for one that may write.`);
      if (me?.actor === "token" && me.collectionId) throw new Problem("out_of_scope", line`The login of this machine covers one collection only (${me.collectionId}), and this is not in it. Run ${commandText("login", { server: this.work.session.origin })} for more.`);
    }
    throw error;
  }
}

type Head = ReturnType<typeof headOf>;
/** `headOf` in the form that the server takes. The description of an agent has no limit in its file, and a YAML escape can write a character that the database does not keep. */
export function textsOf(file: FileContent): Head {
  const { description, ...name } = headOf(file);
  const isKept = description?.isWellFormed() && !description.includes("\0");
  return { ...name, ...(isKept && { description: [...description!].slice(0, LIMITS.descriptionCharacters).join("") }) };
}
/** A name or description that came from the file follows the file. One that was given on the web page stays. Only a skill has its name in the file. */
export async function follow(work: { api: Api; tell(text: Line): void }, saved: Item, before: Head, head: Head): Promise<Item> {
  const change: Head = {};
  const keys = saved.kind === "skill" ? (["name", "description"] as const) : saved.kind === "agent" ? (["description"] as const) : [];
  for (const key of keys) if (saved[key] === before[key] && head[key] !== undefined && head[key] !== before[key]) change[key] = head[key];
  if (!Object.keys(change).length) return saved;
  try {
    return await work.api.update(saved.id, { baseUpdatedAt: saved.updatedAt, ...change });
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    work.tell(line`${saved.name} is saved. The server did not confirm the new name or description from its file: ${error.line}`);
    return saved;
  }
}
const sameFiles = (a: FileEntry[], b: FileEntry[]) => a.length === b.length && a.every((f, i) => f.path === b[i].path && f.sha256 === b[i].sha256 && f.executable === b[i].executable);
const plain = (files: Entry["files"]): FileEntry[] => files.map(({ path, size, sha256: digest, executable }) => ({ path, size, sha256: digest, executable }));
const changedCopy = (copies: Copy[]) => (copies.find((c) => c.states.some((s) => s.state === "changed" || s.state === "new")) ?? copies.find((c) => c.files.length) ?? copies[0]).target;
