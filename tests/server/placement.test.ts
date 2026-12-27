// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeZip } from "../../packages/core/src";
import { whoAsks } from "@/server/access";
import { withoutPlace } from "@/server/placement";
import type { Runtime } from "@/server/runtime";
import { base, dropDatabases } from "./databases";
import { call, collection, endWorld, file, item, person, publicNow, request, skill, world, type As } from "./world";

describe.runIf(base)("the items of a collection that a client cannot place", () => {
  let rt: Runtime;
  beforeAll(async () => { rt = await world("placement"); }, 60_000);
  afterAll(async () => { await endWorld(rt); await dropDatabases(); }, 60_000);

  it("are named, by what the person who asks may see", async () => {
    const owner = await person(rt, { canPublish: true });
    const id = await collection(rt, owner.id, { name: "Tools" });
    const add = (kind: string, path: string, text: string) => item(owner.session, id, writeZip([file(path, text)]), kind);
    await item(owner.session, id, skill());
    await add("instructions", "AGENTS.md", "a");
    const notes = await add("instructions", "notes.md", "a");
    const command = await add("instructions", "go.md", "a");
    expect((await call(owner.session, "PATCH", `/items/${command.id}`, { json: { baseUpdatedAt: command.updatedAt, repositoryPath: ".claude/commands" } })).status).toBe(200);
    await publicNow(rt, id);
    const names = async (as: As) => (await withoutPlace(rt, await whoAsks(rt.db, request(as, "GET", "/me")), id)).map((i) => i.id);
    expect(await names(owner.session)).toEqual([notes.id]);
    // Nobody else learns the folder of the command, so their client does not know it either
    expect(await names((await person(rt)).session)).toEqual([command.id, notes.id]);
  });
});
