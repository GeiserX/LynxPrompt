// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import v1 from "../../spec/v1.json";
import packageJson from "../../package.json";
import { GET as health } from "@/app/api/health/route";
import { GET as live } from "@/app/api/health/live/route";
import { POST as revoke } from "@/app/api/cli-auth/revoke/route";
import { LIMITS } from "../../packages/core/src";
import { findOldPage } from "@/server/old-clients";
import { forgetRates } from "@/server/rate";
import { useRuntime, type Runtime } from "@/server/runtime";
import { base, dropDatabases } from "./databases";
import { call, collection, endWorld, item, ORIGIN, person, request, token, world, type As, type Person, times } from "./world";

const [ok, refused] = v1.kept[0].answers;

describe.runIf(base)("what stays of 4.x", () => {
  let rt: Runtime;
  let owner: Person;
  beforeAll(async () => {
    rt = await world("old");
    owner = await person(rt);
  }, 60_000);
  beforeEach(forgetRates);
  afterAll(async () => {
    await endWorld(rt);
    await dropDatabases();
  });

  describe("v1.json: POST /api/cli-auth/revoke", () => {
    const ask = async (as: As) => {
      const answer = await revoke(new Request(`${ORIGIN}${v1.kept[0].path}`, { method: "POST", headers: request(as, "POST", "/").headers }));
      return { status: answer.status, body: await answer.json() };
    };

    it.each(["write", "read"] as const)("revokes the %s token in use, once", async (role) => {
      const used = await token(rt, owner.id, role);
      const other = await token(rt, owner.id, role);
      expect(await ask(used)).toEqual(ok);
      expect((await call(used, "GET", "/me")).error).toBe("invalid_credential");
      expect((await call(other, "GET", "/me")).status).toBe(200);
      expect(await ask(used)).toEqual(refused);
    });

    it("refuses a read link, a session, an unknown token and no credential", async () => {
      const link = await token(rt, owner.id, "read_link", owner.personal);
      for (const as of [link, owner.session, { bearer: "lp_nothing" }, {}]) expect(await ask(as)).toEqual(refused);
      expect((await call(owner.session, "GET", "/me")).status).toBe(200);
      expect((await rt.db.apiToken.findUniqueOrThrow({ where: { id: link.id } })).revokedAt).toBeNull();
    });

    it("limits how often one address asks", async () => {
      await times(LIMITS.requestsPerMinute, () => ask({}));
      expect((await ask({})).status).toBe(429);
    });

    it("revokes a live token whatever others at its address did, and counts only the tries that fail", async () => {
      const [first, second] = [await token(rt, owner.id, "write"), await token(rt, owner.id, "read")];
      forgetRates();
      expect(await ask(first)).toEqual(ok);
      for (const { status } of await times(LIMITS.requestsPerMinute, () => ask({ bearer: "lp_nothing" }))) expect(status).toBe(401);
      expect((await ask({ bearer: "lp_nothing" })).status).toBe(429);
      expect(await ask(second)).toEqual(ok);
      expect((await rt.db.apiToken.findUniqueOrThrow({ where: { id: second.id } })).revokedAt).not.toBeNull();
    });
  });

  describe("v1.json: old page addresses", () => {
    const asks = (as: As, id: string) => findOldPage(rt, request(as, "GET", "/"), id);
    let reader: Person;
    beforeAll(async () => {
      reader = await person(rt);
      const made = await item(owner.session, owner.personal);
      await rt.db.$executeRaw`UPDATE "Item" SET "id" = 'tpl0000000000000000000001' WHERE "id" = ${made.id}`;
    });

    it.each(v1.pages.cases)("$path, may read: $mayRead", async ({ path, mayRead, redirect }) => {
      const as = mayRead ? owner.session : reader.session;
      expect(await asks(as, path.replace(/^\/(blueprints|templates)\//, ""))).toBe(redirect && `/c/${owner.personal}/${redirect}`);
    });

    it("looks for the place of an item only, and not without end", async () => {
      await rt.db.version.updateMany({ where: { itemId: "tpl0000000000000000000001" }, data: { manifest: new Uint8Array(1) } });
      const page = `/c/${owner.personal}/tpl0000000000000000000001`;
      expect(await asks(owner.session, "tpl0000000000000000000001")).toBe(page);
      await times(LIMITS.requestsPerMinute - 1, () => asks({}, "nothing"));
      expect(await asks(owner.session, "tpl0000000000000000000001")).toBeNull();
      forgetRates();
      expect(await asks(owner.session, "tpl0000000000000000000001")).toBe(page);
    });

    it("counts a cookie that is not live as nobody", async () => {
      expect(await asks({ cookie: "gone" }, "tpl0000000000000000000001")).toBeNull();
      await rt.db.user.update({ where: { id: owner.id }, data: { canPublish: true } });
      const open = await collection(rt, owner.id, { visibility: "public" });
      await rt.db.item.update({ where: { id: "tpl0000000000000000000001" }, data: { collectionId: open } });
      expect(await asks({ cookie: "gone" }, "tpl0000000000000000000001")).toBe(`/c/${open}/tpl0000000000000000000001`);
    });
  });

  describe("GET /api/health", () => {
    const read = async (answer: Response) => ({ status: answer.status, body: await answer.json() });
    it("is ok while the database answers", async () => {
      expect(await read(await health())).toEqual({ status: 200, body: { status: "ok", db: "connected", version: packageJson.version, revision: "unknown" } });
    });

    it("is an error, without the reason, when it does not", async () => {
      useRuntime({ ...rt, db: { $queryRaw: () => Promise.reject(new Error("no")) } } as unknown as Runtime);
      const down = await read(await health());
      useRuntime(undefined);
      vi.stubEnv("DATA_ENCRYPTION_KEY", "");
      const notReady = await read(await health());
      expect((await live()).status).toBe(200);
      vi.unstubAllEnvs();
      useRuntime(rt);
      for (const answer of [down, notReady]) expect(answer).toMatchObject({ status: 503, body: { status: "error", db: "disconnected" } });
    });
  });
});
