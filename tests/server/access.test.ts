// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import spec from "../../spec/access.json";
import type { Runtime } from "@/server/runtime";
import { base, dropDatabases } from "./databases";
import { call, collection, endWorld, file, item, person, publicNow, skill, token, world, type Answer, type As, type Person } from "./world";
import { writeZip } from "../../packages/core/src";

// Every cell of access.json, asked over the API: each actor does each action
// on a private, a public and a stopped collection.

type Actor = keyof typeof spec.actors;
type Scene = { owner: Person; place: string; other: string; thing: { id: string; updatedAt: string }; loginId: string };

const actors = Object.keys(spec.actors) as Actor[];
const NONE: As = {};

describe.runIf(base)("who may do what", () => {
  let rt: Runtime;
  let outsider: Person;
  let admin: Person;
  beforeAll(async () => {
    rt = await world("access");
    outsider = await person(rt);
    admin = await person(rt, { role: "admin" });
  }, 60_000);
  afterAll(async () => {
    await endWorld(rt);
    await dropDatabases();
  }, 60_000);

  /** An owner with one collection that has one item with two versions, and one more collection. */
  async function scene(visibility: "private" | "public", canPublish = true): Promise<Scene> {
    const owner = await person(rt, { canPublish: true });
    const [place, other] = [await collection(rt, owner.id), await collection(rt, owner.id)];
    const made = await item(owner.session, place);
    const saved = await call(owner.session, "POST", `/items/${made.id}/versions`, { meta: { baseVersion: 1, baseCollectionId: place }, archive: writeZip([file("a.md", "a")]) });
    expect(saved.status).toBe(201);
    if (visibility === "public") await publicNow(rt, place);
    if (!canPublish) await rt.db.user.update({ where: { id: owner.id }, data: { canPublish: false } });
    const started = await call(NONE, "POST", "/cli/logins", { json: { codeChallenge: "a".repeat(43), machine: "m", role: "read", scope: "all" } });
    return { owner, place, other, thing: saved.body.item, loginId: started.body.loginId };
  }

  async function credential(actor: Actor, s: Scene): Promise<As> {
    switch (actor) {
      case "owner": return s.owner.session;
      case "stranger": return outsider.session;
      case "admin": return admin.session;
      case "write_token": return token(rt, s.owner.id, "write", s.place);
      case "read_token": return token(rt, s.owner.id, "read", s.place);
      case "read_link": return token(rt, s.owner.id, "read_link", s.place);
      case "write_token_outside": return token(rt, s.owner.id, "write", s.other);
      case "read_token_outside": return token(rt, s.owner.id, "read", s.other);
      case "read_link_outside": return token(rt, s.owner.id, "read_link", s.other);
      case "anonymous": return NONE;
    }
  }

  const moverOf = (as: As, s: Scene) => [outsider, admin].find((p) => p.session === as) ?? s.owner;
  const has = (field: string) => (a: Answer) => (a.status === 200 && field in a.body ? "allow" : "not_found");
  const status = (a: Answer) => (a.status < 300 ? "allow" : a.error!);

  /** Each action as one request that would succeed for the owner. */
  const DO: Record<string, (as: As, s: Scene) => Promise<string>> = {
    "collection.read": async (as, s) => status(await call(as, "GET", `/collections/${s.place}`)),
    "collection.read_root": async (as, s) => has("repositoryRoot")(await call(as, "GET", `/collections/${s.place}`)),
    "collection.update": async (as, s) => status(await call(as, "PATCH", `/collections/${s.place}`, { json: { baseUpdatedAt: await dateOf(s.place), description: "d" } })),
    "collection.publish": async (as, s) =>
      status(await call(as, "POST", `/collections/${s.place}/publish`, { json: { baseUpdatedAt: await dateOf(s.place), reviewed: [stateOf(s.thing)] } })),
    "collection.unpublish": async (as, s) => status(await call(as, "POST", `/collections/${s.place}/unpublish`, { json: { baseUpdatedAt: await dateOf(s.place) } })),
    "collection.delete": async (as, s) => {
      await rt.db.item.deleteMany({ where: { collectionId: s.place } });
      return status(await call(as, "DELETE", `/collections/${s.place}`, { query: { baseUpdatedAt: await dateOf(s.place) } }));
    },
    "item.list": async (as, s) => {
      const answer = await call(as, "GET", "/items", { query: { collection: s.place } });
      if (answer.status === 200) expect(answer.body.data.map((i: any) => i.id)).toEqual([s.thing.id]);
      return status(answer);
    },
    "item.read": async (as, s) => status(await call(as, "GET", `/items/${s.thing.id}`)),
    "item.read_placement": async (as, s) => has("repositoryPath")(await call(as, "GET", `/items/${s.thing.id}`)),
    "item.download": async (as, s) => status(await call(as, "GET", `/items/${s.thing.id}/archive`)),
    "item.create": async (as, s) => status(await call(as, "POST", "/items", { meta: { collectionId: s.place, kind: "skill", publicReviewed: true }, archive: skill() })),
    "item.save": async (as, s) =>
      status(await call(as, "POST", `/items/${s.thing.id}/versions`, { meta: { baseVersion: 2, baseCollectionId: s.place, publicReviewed: true, deleted: ["a.md"] } })),
    "item.update": async (as, s) => status(await call(as, "PATCH", `/items/${s.thing.id}`, { json: { baseUpdatedAt: s.thing.updatedAt, name: "Other" } })),
    "item.review": async (as, s) => status(await call(as, "GET", `/items/${s.thing.id}/review`)),
    // Whoever has collections moves the item to one of them, or one of their items into this one. So only the rule of the action can refuse
    "item.move_out": async (as, s) => {
      const mover = moverOf(as, s);
      const to = await collection(rt, mover.id);
      return status(await call(as, "POST", "/items/move", { json: { items: [{ itemId: s.thing.id, baseVersion: 2, baseCollectionId: s.place }], toCollectionId: to } }));
    },
    "item.move_in": async (as, s) => {
      const mover = moverOf(as, s);
      const from = await collection(rt, mover.id);
      const one = await item(mover.session, from);
      return status(await call(as, "POST", "/items/move", { json: { items: [{ itemId: one.id, baseVersion: 1, baseCollectionId: from }], toCollectionId: s.place, reviewed: [stateOf(one)] } }));
    },
    "item.delete": async (as, s) => status(await call(as, "DELETE", `/items/${s.thing.id}`, { query: { baseVersion: "2", baseCollectionId: s.place } })),
    "item.restore": async (as, s) => status(await call(as, "POST", `/items/${s.thing.id}/versions/1/restore`, { json: { baseVersion: 2, baseCollectionId: s.place, publicReviewed: true } })),
    "history.list": async (as, s) => status(await call(as, "GET", `/items/${s.thing.id}/versions`)),
    "history.read": async (as, s) => status(await call(as, "GET", `/items/${s.thing.id}/versions/1`)),
    "history.download": async (as, s) => status(await call(as, "GET", `/items/${s.thing.id}/versions/1/archive`)),
    "history.delete": async (as, s) => status(await call(as, "DELETE", `/items/${s.thing.id}/versions/1`, { query: { baseVersion: "2" } })),
  };
  const stateOf = (item: any) => ({ itemId: item.id, version: item.version, updatedAt: item.updatedAt });
  const dateOf = async (id: string) => (await rt.db.collection.findUniqueOrThrow({ where: { id } })).updatedAt.toISOString();

  const placed = Object.entries(spec.actions).filter(([, a]) => "private" in a) as unknown as [string, Record<"private" | "public", Record<Actor, string>>][];
  it("asks for every action that is about a collection", () => expect(Object.keys(DO).sort()).toEqual(placed.map(([name]) => name).sort()));

  describe.each(["private", "public"] as const)("on a %s collection", (visibility) => {
    it.each(placed)("%s", async (action, cells) => {
      for (const actor of actors) {
        const s = await scene(visibility);
        const got = await DO[action](await credential(actor, s), s);
        const denied = got === "sign_in_required" && actor === "anonymous" ? "deny" : got === "not_found" ? "deny" : got;
        expect(denied, actor).toBe(cells[visibility][actor]);
      }
    });
  });

  it.each(spec.suspended.cases.map((c) => [c.action, c.actor, c.answer] as const))("a stopped collection: %s by %s gives %s", async (action, actor, answer) => {
    const s = await scene("public", false);
    expect(await DO[action](await credential(actor as Actor, s), s)).toBe(answer);
  });

  // ---- what is not about one collection. "Outside" credentials are live ones of another account, so they reach that account.
  const OWN: Record<string, (as: As, s: Scene) => Promise<Answer>> = {
    "account.read": (as) => call(as, "GET", "/me"),
    "account.update": (as) => call(as, "PATCH", "/me", { json: { name: "New" } }),
    "account.export": (as) => call(as, "GET", "/me/export"),
    "account.sign_out": (as) => call(as, "DELETE", "/me/sessions"),
    "account.delete": (as, s) => call(as, "POST", "/me/delete", { json: { confirm: s.owner.email } }),
    "token.list": (as) => call(as, "GET", "/tokens"),
    "token.create": (as) => call(as, "POST", "/tokens", { json: { name: "n", role: "read", scope: "all" } }),
    "token.revoke": async (as, s) => call(as, "DELETE", `/tokens/${(await token(rt, s.owner.id, "read")).id}`),
    "token.revoke_self": (as) => call(as, "DELETE", "/token"),
    "cli.decide": (as, s) => call(as, "GET", `/cli/logins/${s.loginId}`),
    "cli.start": (as) => call(as, "POST", "/cli/logins", { json: { codeChallenge: "a".repeat(43), machine: "m", role: "read", scope: "all" } }),
    "cli.collect": async (as) => {
      const { createHash } = await import("node:crypto");
      const codeVerifier = "v".repeat(43);
      const started = await call(NONE, "POST", "/cli/logins", { json: { codeChallenge: createHash("sha256").update(codeVerifier).digest("base64url"), machine: "m", role: "read", scope: "all" } });
      return call(as, "POST", `/cli/logins/${started.body.loginId}/token`, { json: { codeVerifier }, headers: { origin: null } });
    },
    "admin.users": (as) => call(as, "GET", "/admin/users"),
    "admin.settings": (as) => call(as, "GET", "/admin/settings"),
    "public.search": (as) => call(as, "GET", "/public/items"),
    "collection.list": (as) => call(as, "GET", "/collections"),
    "collection.create": (as) => call(as, "POST", "/collections", { json: { name: "New" } }),
  };
  const own = Object.entries(spec.actions).filter(([, a]) => "any" in a && !("onDeny" in a)) as unknown as [string, { any: Record<Actor, string> }][];
  it("asks for every action on the own account", () => expect(Object.keys(OWN).sort()).toEqual(own.map(([name]) => name).sort()));

  it.each(own)("%s", async (action, { any }) => {
    for (const actor of ["owner", "write_token", "read_token", "read_link", "anonymous"] as const) {
      const s = await scene("private");
      const answer = await OWN[action](await credential(actor, s), s);
      const expected = any[actor] === "allow" ? "allow" : actor === "anonymous" ? "sign_in_required" : "not_found";
      expect(status(answer), actor).toBe(expected);
    }
  });

  it("an admin sees the admin pages, and as much of others as a stranger", async () => {
    for (const path of ["/admin/users", "/admin/settings"]) expect((await call(admin.session, "GET", path)).status).toBe(200);
    // The same account behind a token is no admin
    const asToken = await token(rt, admin.id, "write");
    for (const path of ["/admin/users", "/admin/settings"]) expect((await call(asToken, "GET", path)).error).toBe("not_found");
  });

  it("shows the address and the storage to the browser only", async () => {
    const s = await scene("private");
    expect((await call(s.owner.session, "GET", "/me")).body).toMatchObject({ actor: "session", account: { email: s.owner.email }, storage: { usedBytes: 8192 } });
    for (const actor of ["write_token", "read_token", "read_link"] as const) {
      const { body } = await call(await credential(actor, s), "GET", "/me");
      expect(JSON.stringify(body)).not.toMatch(/email|usedBytes|example\.com/);
    }
  });

  it("a scope covers its collection in lists, and `all` covers a later one", async () => {
    const s = await scene("private");
    const [one, all] = [await token(rt, s.owner.id, "read", s.place), await token(rt, s.owner.id, "read")];
    const later = await collection(rt, s.owner.id);
    await item(s.owner.session, later);
    const ids = async (as: As) => (await call(as, "GET", "/collections")).body.data.map((c: any) => c.id);
    expect(await ids(one)).toEqual([s.place]);
    expect(await ids(all)).toContain(later);
    expect((await call(one, "GET", "/items")).body.data.map((i: any) => i.id)).toEqual([s.thing.id]);
    expect((await call(all, "GET", "/items")).body.data).toHaveLength(2);
  });

  it("answers an unknown id and a hidden one with the same bytes", async () => {
    const s = await scene("private");
    for (const as of [outsider.session, admin.session, NONE]) {
      const [hidden, unknown] = [await call(as, "GET", `/items/${s.thing.id}`), await call(as, "GET", "/items/does-not-exist")];
      expect(hidden.bytes.equals(unknown.bytes)).toBe(true);
      expect(hidden.status).toBe(404);
    }
  });

  it("judges an Authorization header alone", async () => {
    const s = await scene("public");
    for (const authorization of ["Bearer lp_nothing", "Basic abc", "", "Bearer"]) {
      const answer = await call(s.owner.session, "GET", `/items/${s.thing.id}`, { headers: { authorization } });
      expect(answer.error, authorization).toBe("invalid_credential");
      expect(answer.headers.has("set-cookie")).toBe(false);
    }
  });

  it("takes the cookie away that is not live, and then answers like without one", async () => {
    const s = await scene("public");
    const answer = await call({ cookie: "gone" }, "GET", `/items/${s.thing.id}`);
    expect(answer.error).toBe("invalid_credential");
    expect(answer.headers.get("set-cookie")).toMatch(/^next-auth\.session-token=; .*Max-Age=0/);
    await rt.db.session.updateMany({ where: { userId: s.owner.id }, data: { createdAt: new Date(0), expires: new Date(1) } });
    expect((await call(s.owner.session, "GET", "/me")).error).toBe("invalid_credential");
  });

  it("a token that ended is not live", async () => {
    const s = await scene("public");
    const [revoked, expired] = [await token(rt, s.owner.id, "read"), await token(rt, s.owner.id, "read")];
    await rt.db.apiToken.update({ where: { id: revoked.id }, data: { revokedAt: new Date() } });
    await rt.db.apiToken.update({ where: { id: expired.id }, data: { createdAt: new Date(0), expiresAt: new Date(1) } });
    for (const as of [revoked, expired]) expect((await call(as, "GET", `/items/${s.thing.id}`)).error).toBe("invalid_credential");
  });
});
