// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import spec from "../../spec/changes.json";
import { LIMITS, writeZip } from "../../packages/core/src";
import { findSession } from "@/server/access";
import type { ApiError } from "@/server/api/errors";
import { saveVersion } from "@/server/items";
import type { Runtime } from "@/server/runtime";
import { base, dropDatabases } from "./databases";
import { call, collection, endWorld, file, item, person, publicNow, skill, token, world, type Answer, type Person } from "./world";

const said = (a: Answer) => (a.status < 300 ? "ok" : a.error!);
/** A version with exactly this many unpacked bytes. */
const sized = (bytes: number, letter = "x") => writeZip([file("AGENTS.md", letter.repeat(bytes))]);

describe.runIf(base)("changes.json", () => {
  let rt: Runtime;
  let owner: Person;
  beforeAll(async () => {
    rt = await world("changes");
  }, 60_000);
  afterAll(async () => {
    await endWorld(rt);
    await dropDatabases();
  }, 60_000);
  beforeEach(async () => {
    // Every total starts at nothing
    await rt.db.$executeRaw`DELETE FROM "Item"`;
    owner = await person(rt, { canPublish: true });
  });

  describe("bases", () => {
    let places: Record<string, string>;
    let ids: Record<string, string>;
    let saves = 0;
    const nameOf = (id: string) => Object.keys(places).find((name) => places[name] === id);

    beforeEach(async () => {
      places = {};
      for (const name of ["A", "B", "C"]) places[name] = await collection(rt, owner.id, { name });
      ids = { "item-1": (await item(owner.session, places.A)).id, "item-2": (await item(owner.session, places.A)).id };
      await rt.db.version.updateMany({ where: { itemId: ids["item-1"] }, data: { number: 7 } });
      await rt.db.item.update({ where: { id: ids["item-1"] }, data: { currentVersion: 7 } });
      // An old version, for the restore
      const old = await rt.db.version.findFirstOrThrow({ where: { itemId: ids["item-1"] } });
      await rt.db.version.create({ data: { ...old, id: "old" + ids["item-1"].slice(3), number: 1 } });
    });

    const run: Record<string, (step: any) => Promise<Answer>> = {
      move: (s) =>
        call(owner.session, "POST", "/items/move", {
          json: { toCollectionId: places[s.to], items: s.items.map((i: any) => ({ ...i, itemId: ids[i.itemId], baseCollectionId: places[i.baseCollectionId] })) },
        }),
      delete: (s) => call(owner.session, "DELETE", `/items/${ids[s.itemId]}`, { query: { baseVersion: `${s.baseVersion}`, baseCollectionId: places[s.baseCollectionId] } }),
      save: (s) =>
        call(owner.session, "POST", `/items/${ids[s.itemId]}/versions`, {
          meta: { baseVersion: s.baseVersion, baseCollectionId: places[s.baseCollectionId] }, archive: writeZip([file("n.md", `${saves++}`)]),
        }),
      restore: (s) => call(owner.session, "POST", `/items/${ids[s.itemId]}/versions/1/restore`, { json: { baseVersion: s.baseVersion, baseCollectionId: places[s.baseCollectionId] } }),
      rename: async (s) => {
        const { updatedAt } = await rt.db.item.findUniqueOrThrow({ where: { id: ids[s.itemId] } });
        return call(owner.session, "PATCH", `/items/${ids[s.itemId]}`, { json: { baseUpdatedAt: updatedAt.toISOString(), name: "Other" } });
      },
    };

    it.each(spec.bases.cases.map((c) => [c.name, c] as const))("%s", async (_name, c) => {
      const answers: string[] = [];
      for (const step of c.steps) answers.push(said(await run[step.op](step)));
      expect(answers).toEqual(c.answers);
      for (const [name, place] of Object.entries(c.end)) {
        const row = await rt.db.item.findUniqueOrThrow({ where: { id: ids[name] } });
        expect(nameOf(row.collectionId)).toBe(place);
      }
      if (!Object.keys(c.end).length) expect(await rt.db.item.count({ where: { id: ids["item-1"] } })).toBe(0);
    });

    it("names what changed", async () => {
      const step = { items: [{ itemId: "item-1", baseVersion: 6, baseCollectionId: "A" }], to: "B" };
      expect((await run.move(step)).body.details).toEqual({ itemId: ids["item-1"], baseVersion: 6, currentVersion: 7 });
      const moved = await run.move({ items: [{ itemId: "item-1", baseVersion: 7, baseCollectionId: "A" }], to: "B" });
      expect((await run.save({ itemId: "item-1", baseVersion: 7, baseCollectionId: "A" })).body.details).toEqual({ itemId: ids["item-1"], currentUpdatedAt: moved.body.items[0].updatedAt });
    });
  });

  describe("at the same time", () => {
    // Below the limit on uploads at once, so that all of them meet at the lock
    const save = async (id: string, place: string, text: string) => {
      const who = (await findSession(rt.db, owner.session.cookie!))!;
      const meta = { baseVersion: 1, baseCollectionId: place, publicReviewed: false, deleted: [] };
      return saveVersion(rt, who, id, meta, writeZip([file("n.md", text)])).then(() => "ok", (error: ApiError) => error.code);
    };

    it("of many saves on one base exactly one wins", async () => {
      const place = await collection(rt, owner.id);
      const { id } = await item(owner.session, place);
      const answers = (await Promise.all(Array.from({ length: 8 }, (_, i) => save(id, place, `${i}`))));
      expect(answers.filter((a) => a === "ok")).toHaveLength(1);
      expect(answers.filter((a) => a === "version_conflict")).toHaveLength(7);
      expect(await rt.db.version.count({ where: { itemId: id } })).toBe(2);
    });

    it("of many moves on one base exactly one wins", async () => {
      const place = await collection(rt, owner.id);
      const { id } = await item(owner.session, place);
      const targets = await Promise.all(Array.from({ length: 6 }, () => collection(rt, owner.id)));
      const answers = await Promise.all(
        targets.map((toCollectionId) => call(owner.session, "POST", "/items/move", { json: { toCollectionId, items: [{ itemId: id, baseVersion: 1, baseCollectionId: place }] } }))
      );
      expect(answers.map(said).filter((a) => a === "ok")).toHaveLength(1);
      expect(answers.map(said).filter((a) => a === "changed_since_read")).toHaveLength(5);
      const won = answers.find((a) => a.status === 200)!;
      expect((await rt.db.item.findUniqueOrThrow({ where: { id } })).collectionId).toBe(won.body.items[0].collectionId);
    });

    it("a save and a publish do not pass each other", async () => {
      for (let round = 0; round < 5; round++) {
        const place = await collection(rt, owner.id);
        const { id, updatedAt: seen } = await item(owner.session, place);
        const { updatedAt } = await rt.db.collection.findUniqueOrThrow({ where: { id: place } });
        const [saved, published] = await Promise.all([
          save(id, place, `${round}`),
          call(owner.session, "POST", `/collections/${place}/publish`, { json: { baseUpdatedAt: updatedAt.toISOString(), reviewed: [{ itemId: id, version: 1, updatedAt: seen }] } }),
        ]);
        // Whoever comes second sees what the first one did
        expect([["ok", "review_outdated"], ["review_required", "ok"]]).toContainEqual([saved, said(published)]);
      }
    });

    it("two accounts cannot both take the last room of the instance", async () => {
      const people = await Promise.all([person(rt), person(rt), person(rt), person(rt)]);
      const full = { ...rt, maxInstanceBytes: LIMITS.countedBytesPerVersion };
      const { useRuntime } = await import("@/server/runtime");
      useRuntime(full);
      try {
        const answers = await Promise.all(people.map((p) => call(p.session, "POST", "/items", { meta: { collectionId: p.personal, kind: "skill" }, archive: skill() })));
        expect(answers.map(said).sort()).toEqual(["instance_full", "instance_full", "instance_full", "ok"]);
      } finally {
        useRuntime(rt);
      }
    });

    it("new tokens stop at the limit", async () => {
      await rt.db.apiToken.createMany({
        data: Array.from({ length: LIMITS.tokensPerUser - 1 }, (_, i) => ({
          id: `${owner.id.slice(0, 20)}${i}`, userId: owner.id, name: "t", role: "read" as const, scope: "all" as const, createdAt: new Date(), expiresAt: new Date(Date.now() + 1e6),
          tokenHash: `${owner.id}${`${i}`.padStart(32, "0")}`, lastFour: "0000",
        })),
      });
      const answers = await Promise.all(Array.from({ length: 5 }, () => call(owner.session, "POST", "/tokens", { json: { name: "n", role: "read", scope: "all" } })));
      expect(answers.map(said).sort()).toEqual(["limit_exceeded", "limit_exceeded", "limit_exceeded", "limit_exceeded", "ok"]);
      expect(answers.find((a) => a.status === 422)!.body.details).toEqual({ limit: "tokensPerUser", max: 100, actual: 101 });
    });
  });

  it.each(spec.review.cases.map((c) => [`${c.change}, may publish ${c.mayPublish}, base ${c.base}, review ${c.request}: ${c.answer}`, c] as const))("review: %s", async (_name, c) => {
    const place = await collection(rt, owner.id);
    const { id, updatedAt: made } = await item(owner.session, place);
    if (c.change === "save") await publicNow(rt, place);
    const target = await collection(rt, owner.id, { visibility: "public" });
    const old = c.request === "old texts" && (await call(owner.session, "PATCH", `/items/${id}`, { json: { baseUpdatedAt: made, name: "Another name" } })).body;
    const reviewed = c.request === "missing" ? {} : { reviewed: [{ itemId: id, version: c.request === "old" ? 2 : 1, updatedAt: made }] };
    if (!c.mayPublish) await rt.db.user.update({ where: { id: owner.id }, data: { canPublish: false } });
    const { updatedAt } = await rt.db.collection.findUniqueOrThrow({ where: { id: place } });
    const answer =
      c.change === "publish"
        ? await call(owner.session, "POST", `/collections/${place}/publish`, {
            json: {
              baseUpdatedAt: c.base === "right" ? updatedAt.toISOString() : "2020-01-01T00:00:00.000Z",
              ...reviewed,
            },
          })
        : c.change === "move"
        ? await call(owner.session, "POST", "/items/move", {
            json: { items: [{ itemId: id, baseVersion: c.base === "right" ? 1 : 3, baseCollectionId: place }], toCollectionId: target, ...reviewed },
          })
        : await call(owner.session, "POST", `/items/${id}/versions`, {
            meta: { baseVersion: c.base === "right" ? 1 : 3, baseCollectionId: place, ...(c.request === "missing" ? {} : { publicReviewed: true }) }, archive: writeZip([file("n.md", "n")]),
          });
    expect(said(answer)).toBe(c.answer);
    if (c.answer === "review_required" && c.change === "save") {
      expect(answer.body.details.reviews).toMatchObject([{ itemId: id, version: null, updatedAt: made, name: "tidy-notes", files: [{ path: "SKILL.md" }, { path: "n.md" }] }]);
    }
    if (c.answer === "review_outdated") expect(answer.body.details.items).toEqual([{ itemId: id, version: 1, updatedAt: old ? old.updatedAt : made }]);
    if (c.change === "move") expect((await rt.db.item.findUniqueOrThrow({ where: { id } })).collectionId).toBe(c.answer === "ok" ? target : place);
    if (c.answer !== "ok") expect(await rt.db.version.count({ where: { itemId: id } })).toBe(1);
  });

  it.each(spec.storage.cases.map((c) => [c.name, c] as const))("storage: %s", async (_name, c) => {
    // Rows that only have a size. The rest of the instance belongs to somebody else.
    const parts = (total: number) => [...Array<number>(Math.floor(total / 5_000_000)).fill(5_000_000), ...(total % 5_000_000 ? [total % 5_000_000] : [])];
    const fill = async (who: Person, total: number) => {
      const own = await collection(rt, who.id);
      const { id } = await item(who.session, own, sized(1), "instructions");
      const row = await rt.db.version.findFirstOrThrow({ where: { itemId: id } });
      const [first, ...more] = parts(total);
      await rt.db.version.createMany({ data: more.map((size, i) => ({ ...row, id: `${i}-${id.slice(0, 20)}`, number: i + 2, size })) });
      // The one that opens is the current one
      await rt.db.version.update({ where: { id: row.id }, data: { size: first, number: more.length + 2 } });
      return { id, own };
    };
    const people = [owner, ...(await Promise.all(c.add.slice(1).map(() => person(rt))))];
    let mine: { id: string; own: string } | undefined;
    for (const who of people) if (c.user) mine = await fill(who, c.user);
    const others = c.instance - c.user * people.length;
    const somebody = await person(rt);
    if (others > 0) await fill(somebody, others);
    await rt.db.$executeRaw`UPDATE "Item" i SET "currentVersion" = (SELECT max("number") FROM "Version" WHERE "itemId" = i."id")`;
    expect(await total(rt)).toBe(c.instance);
    if (c.free) {
      const { count } = await rt.db.version.deleteMany({ where: { itemId: mine!.id, number: 2 } });
      expect(count).toBe(1);
    }

    const answers: Answer[] = [];
    for (const [i, size] of c.add.entries()) {
      const who = people[i];
      if (c.unchanged) {
        // The files of the current version, sent again
        const { currentVersion } = await rt.db.item.findUniqueOrThrow({ where: { id: mine!.id } });
        answers.push(await call(who.session, "POST", `/items/${mine!.id}/versions`, { meta: { baseVersion: currentVersion, baseCollectionId: mine!.own }, archive: sized(1) }));
        expect(answers[i].body.created).toBe(false);
      } else answers.push(await call(who.session, "POST", "/items", { meta: { collectionId: who.personal, kind: "instructions" }, archive: sized(size) }));
    }
    expect(answers.map(said)).toEqual(c.answers);
    if (c.actual) expect(answers[0].body.details).toEqual({ limit: "storedBytesPerUser", max: LIMITS.storedBytesPerUser, actual: c.actual });
    expect(await total(rt)).toBe(c.instanceAfter);
    if (c.answers.at(-1) === "ok") expect((await call(people.at(-1)!.session, "GET", "/me")).body.storage.usedBytes).toBe(c.user + (c.unchanged ? 0 : Math.max(c.add.at(-1)!, 4096)));
  });

  it.each(spec.fields.cases.map((c) => [`${c.field} ${JSON.stringify(c.text)} x${c.times ?? 1}${c.kind ? ` ${c.kind}` : ""}`, c] as const))("fields: %s", async (_name, c) => {
    const value = c.text === null ? null : c.text.repeat(c.times ?? 1);
    const kind = c.kind ?? "instructions";
    const archive = kind === "skill" ? skill() : sized(3);
    const place = await collection(rt, owner.id);
    const update = async () => {
      const made = await item(owner.session, place, archive, kind);
      return call(owner.session, "PATCH", `/items/${made.id}`, { json: { baseUpdatedAt: made.updatedAt, [c.field]: value } });
    };
    const create = () => call(owner.session, "POST", "/items", { meta: { collectionId: place, kind, [c.field]: value }, archive });
    const answers =
      c.field === "repositoryRoot" ? [await call(owner.session, "POST", "/collections", { json: { name: "New", repositoryRoot: value } })]
      : c.field === "note" ? [await create()]
      : [await create(), await update()];
    for (const answer of answers) {
      expect(said(answer)).toBe(c.answer ?? "ok");
      if (c.answer === "path_refused") expect(answer.body.details.paths[0].path).toBe(value);
      if (c.answer) continue;
      const kept = c.field === "note" ? (await call(owner.session, "GET", `/items/${answer.body.id}/versions/1`)).body.note : answer.body[c.field];
      expect(kept).toBe(c.stored ?? value);
    }
  });

  describe("tokens", () => {
    it.each(spec.tokens.cases.map((c) => [`${c.role} ${c.scope} ${JSON.stringify(c.collection)}`, c] as const))("%s", async (_name, c) => {
      const stranger = await person(rt);
      const whose = c.collection?.mine === false ? stranger : owner;
      const collectionId = c.collection && (c.collection.personal ? whose.personal : await collection(rt, whose.id, { visibility: c.collection.marked as "private" | "public" }));
      const body = { name: "n", role: c.role, scope: c.scope, ...(collectionId ? { collectionId } : {}) };
      const answer = await call(owner.session, "POST", "/tokens", { json: body });
      expect(said(answer)).toBe(c.answer);
      if (c.answer === "ok") {
        expect(answer.body.secret).toMatch(c.role === "read_link" ? /^lpr_[0-9a-f]{64}$/ : /^lp_[0-9a-f]{64}$/);
        expect((await call({ bearer: answer.body.secret }, "GET", "/me")).status).toBe(200);
        expect(JSON.stringify((await call(owner.session, "GET", "/tokens")).body)).not.toContain(answer.body.secret);
      }
    });

    it("a deleted collection takes its tokens with it, and `all` stays", async () => {
      const place = await collection(rt, owner.id);
      const [one, all] = [await token(rt, owner.id, "write", place), await token(rt, owner.id, "write")];
      const { updatedAt } = await rt.db.collection.findUniqueOrThrow({ where: { id: place } });
      expect((await call(owner.session, "DELETE", `/collections/${place}`, { query: { baseUpdatedAt: updatedAt.toISOString() } })).status).toBe(204);
      expect((await call(one, "GET", "/me")).error).toBe("invalid_credential");
      expect((await call(all, "GET", "/me")).status).toBe(200);
      const [listed] = (await call(owner.session, "GET", "/tokens")).body.data.filter((t: any) => t.id === one.id);
      expect(listed).toMatchObject({ collectionId: null, scope: "collection" });
      expect(listed.revokedAt).not.toBeNull();
    });
  });
});

const total = async (rt: Runtime) => Number((await rt.db.$queryRaw<{ t: bigint }[]>`SELECT COALESCE(sum(GREATEST("size", 4096)), 0)::bigint AS t FROM "Version"`)[0].t);
