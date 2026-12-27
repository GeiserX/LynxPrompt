// @vitest-environment node
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Runtime } from "@/server/runtime";
import { base, dropDatabases } from "../server/databases";
import { call, endWorld, item, person, skill, token, world, type Person } from "../server/world";
import { Machine, put, serve, type Served } from "./serve";

// The commands under "The API" in docs/usage.md, as they are written there. Windows has no zip.
describe.skipIf(!base || process.platform === "win32")("the API section of the usage page", () => {
  let rt: Runtime, server: Served, me: Person, m: Machine, bearer: string;
  beforeAll(async () => {
    rt = await world("usage");
    server = await serve();
    me = await person(rt);
    bearer = (await token(rt, me.id, "write")).bearer!;
    m = new Machine(server.url);
  }, 120_000);
  afterAll(async () => {
    m?.remove();
    await server?.close();
    await endWorld(rt);
    await dropDatabases();
  });

  it("stores a skill, finds it and downloads it", async () => {
    const page = readFileSync("docs/usage.md", "utf8");
    const [reads, upload] = [...page.slice(page.indexOf("## The API")).matchAll(/```bash\n(.*?)```/gs)].map((block) => block[1].replaceAll("https://prompts.example.com", server.url));
    const folder = m.project("p");
    put(folder, { "tidy-notes/SKILL.md": "---\nname: tidy-notes\ndescription: Another text.\n---\nText\n", "tidy-notes/scripts/run.sh": "echo\n" });
    const run = (script: string, more: Record<string, string>) => new Promise<{ status: number | null; out: string; err: string }>((done) => {
      const child = spawn("bash", ["-ec", script], { cwd: folder, env: { ...m.env, LYNXPROMPT_TOKEN: bearer, ...more } as unknown as NodeJS.ProcessEnv });
      let [out, err] = ["", ""];
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("close", (status) => done({ status, out, err }));
    });
    expect(upload).toContain("/api/v2/items");
    const sent = await run(upload, { COLLECTION: me.personal });
    expect(sent).toMatchObject({ status: 0, err: "" });
    const made = JSON.parse(sent.out.slice(sent.out.indexOf("{")));
    expect(made).toMatchObject({ name: "tidy-notes", description: "Sorts the notes of a week", kind: "skill", version: 1, collectionId: me.personal, manifest: { files: [{ path: "SKILL.md" }, { path: "scripts/run.sh" }] } });

    const got = await run(`${reads}\nunzip -l item.zip`, { ID: made.id });
    expect(got).toMatchObject({ status: 0, err: "" });
    expect(JSON.parse(got.out.split("\n")[0].split(/(?<=\})(?=\{)/)[0]).data).toMatchObject([{ id: made.id }]);
    expect(got.out).toContain("scripts/run.sh");

    // What the page says about words, with its own example
    const [, short, long] = /`(\w+)` finds `(\w+)`/.exec(page) ?? [];
    expect(page).toContain(`\`${long}\` does not find \`${short}\``);
    const found = async (q: string) => (await call(me.session, "GET", "/items", { query: { q } })).body.data.map((i: { name: string }) => i.name);
    for (const word of [short, long]) await item(me.session, me.personal, skill(`has-${word}`));
    expect((await found(short)).sort()).toEqual([`has-${short}`, `has-${long}`]);
    expect(await found(long)).toEqual([`has-${long}`]);
  }, 60_000);
});
