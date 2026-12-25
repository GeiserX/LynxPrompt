// @vitest-environment node
import { exec } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Runtime } from "@/server/runtime";
import { base, dropDatabases } from "../server/databases";
import { call, collection, endWorld, item, person, publicNow, skill, file, token, world, type Person } from "../server/world";
import { writeZip } from "../../packages/core/src";
import { CLI, get, Machine, put, serve, tree, type Served } from "./serve";

// The way of a person with the built client: sign in, send a folder, take it
// elsewhere, edit both sides, meet a conflict, sign out.

const SKILL = "---\nname: tidy-notes\ndescription: Tidies notes.\n---\nSteps.\n";
const bits = process.platform !== "win32";

describe.skipIf(!base)("lynxp against the server of version 5", () => {
  let rt: Runtime, server: Served, me: Person, laptop: Machine, desktop: Machine;
  const machines: Machine[] = [];
  const machine = (more?: Record<string, string>) => { const m = new Machine(server.url, more); machines.push(m); return m; };

  /** Reads the code from the terminal and approves it, as the person does in the browser. */
  async function signIn(on: Machine, args: string[] = [], who = me): Promise<{ status: number | null; out: string; err: string }> {
    const child = on.start(on.home, ["login", "--no-browser", ...args]);
    let [out, err, approved] = ["", "", false];
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => {
      err += d;
      const [, id, a, b] = /cli=([\w-]+)[\s\S]*Code: (\w{4})-(\w{4})/.exec(err) ?? [];
      if (!id || approved) return;
      approved = true;
      void (async () => {
        const asked = (await call(who.session, "GET", `/cli/logins/${id}`)).body;
        const { role, scope, collectionId, expiresInDays } = asked;
        await call(who.session, "POST", `/cli/logins/${id}/approve`, { json: { code: `${a}${b}`, role, scope, ...(collectionId && { collectionId }), expiresInDays } });
      })();
    });
    return new Promise((done) => child.on("close", (status) => done({ status, out, err })));
  }

  beforeAll(async () => {
    rt = await world("client");
    server = await serve();
    me = await person(rt);
    [laptop, desktop] = [machine(), machine()];
  }, 120_000);
  afterAll(async () => {
    machines.forEach((m) => m.remove());
    await server?.close();
    await endWorld(rt);
    await dropDatabases();
  });

  it("goes from a first login to a logout", async () => {
    const work = laptop.project("work");
    const away = desktop.project("away");
    const place = ".agents/skills/tidy-notes";
    put(work, { [`${place}/SKILL.md`]: SKILL, [`${place}/scripts/run.sh`]: "echo hi\n", [`${place}/.DS_Store`]: "x" });
    if (bits) fs.chmodSync(join(work, place, "scripts/run.sh"), 0o755);

    expect((await laptop.run(work, ["push", place])).err).toContain(`Run \`lynxp login --server ${server.url}\``);
    const signed = await signIn(laptop);
    expect(signed, signed.err).toMatchObject({ status: 0 });
    expect(signed.out).toContain("may read and write all collections");
    const settings = join(process.platform === "win32" ? laptop.env.APPDATA : join(laptop.home, ".config"), "lynxprompt");
    if (bits) expect([fs.statSync(settings).mode & 0o777, fs.statSync(join(settings, "logins.json")).mode & 0o777]).toEqual([0o700, 0o600]);
    await signIn(desktop, ["--days", "7"]);

    // Send it, and find it unchanged
    const sent = await laptop.run(work, ["push", place, "--json"]);
    expect(sent, sent.err).toMatchObject({ status: 0, json: { ok: true, items: [{ name: "tidy-notes", version: 1, result: "created", sent: ["SKILL.md", "scripts/run.sh"] }] } });
    expect(sent.err).toContain(".DS_Store");
    const { id } = sent.json.items[0];
    expect((await call(me.session, "GET", `/items/${id}`)).body).toMatchObject({ kind: "skill", name: "tidy-notes", description: "Tidies notes.", collectionId: me.personal });
    expect(await laptop.run(work, ["status"])).toMatchObject({ status: 0 });
    expect((await laptop.run(work, ["push"])).out).toBe("Nothing to push.\n");

    // Take it on another machine, by name
    const pulled = await desktop.run(away, ["pull", "tidy-notes"]);
    expect(pulled, pulled.err).toMatchObject({ status: 0 });
    expect(tree(join(away, ".agents"))).toEqual({ "skills/tidy-notes/SKILL.md": SKILL, "skills/tidy-notes/scripts/run.sh": "echo hi\n" });
    if (bits) expect(fs.statSync(join(away, place, "scripts/run.sh")).mode & 0o100).toBe(0o100);
    expect(JSON.parse(get(away, ".lynxprompt/items.json"))).toEqual(JSON.parse(get(work, ".lynxprompt/items.json")));

    // Edit there, send it, and bring it here
    put(away, { [`${place}/SKILL.md`]: `${SKILL}More.\n`, [`${place}/notes.md`]: "New\n" });
    fs.rmSync(join(away, place, "scripts/run.sh"));
    expect(await desktop.run(away, ["status"])).toMatchObject({ status: 1 });
    const refused = await desktop.run(away, ["push"]);
    expect(refused, refused.out).toMatchObject({ status: 2 });
    expect(refused.err).toContain("Gone here, and gone from the new version: scripts/run.sh");
    expect((await call(me.session, "GET", `/items/${id}`)).body.version).toBe(1);
    const saved = await desktop.run(away, ["push", "--yes", "-m", "Shorter", "--json"]);
    expect(saved, saved.err).toMatchObject({ status: 0, json: { items: [{ version: 2, sent: ["SKILL.md", "notes.md"], deleted: ["scripts/run.sh"] }] } });
    expect((await call(me.session, "GET", `/items/${id}/versions/2`)).body.note).toBe("Shorter");

    expect((await laptop.run(work, ["status"])).out).toContain("version 2 on the server, 1 here");
    const diff = await laptop.run(work, ["diff"]);
    expect(diff.status).toBe(0);
    expect(diff.out).toContain("notes.md: only on the server");
    expect(diff.out).toContain("-More.");
    expect(await laptop.run(work, ["pull"])).toMatchObject({ status: 2 });
    expect(fs.existsSync(join(work, place, "notes.md"))).toBe(false);
    expect(await laptop.run(work, ["pull", "--yes"])).toMatchObject({ status: 0 });
    expect(tree(join(work, place))).toEqual({ ".DS_Store": "x", "SKILL.md": `${SKILL}More.\n`, "notes.md": "New\n" });

    // Change it on both sides
    put(work, { [`${place}/SKILL.md`]: `${SKILL}Mine.\n` });
    put(away, { [`${place}/SKILL.md`]: `${SKILL}Theirs.\n` });
    expect(await desktop.run(away, ["push"])).toMatchObject({ status: 0 });
    for (const command of ["pull", "push"]) {
      const conflict = await laptop.run(work, [command]);
      expect(conflict, conflict.out).toMatchObject({ status: 2 });
      expect(conflict.err).toContain("changed here and on the server");
    }
    expect(get(work, `${place}/SKILL.md`)).toBe(`${SKILL}Mine.\n`);
    expect(await laptop.run(work, ["pull", place, "--keep"])).toMatchObject({ status: 0 });
    expect(get(work, `${place}/SKILL.md`)).toBe(`${SKILL}Mine.\n`);
    expect((await laptop.run(work, ["push", "--json"])).json.items[0].version).toBe(4);
    expect(await desktop.run(away, ["pull", place, "--replace"])).toMatchObject({ status: 0 });
    expect(get(away, `${place}/SKILL.md`)).toBe(`${SKILL}Mine.\n`);

    // Sign out, which ends the token on the server
    const { logins } = JSON.parse(get(settings, "logins.json"));
    const secret = logins[server.url].token;
    expect(await laptop.run(work, ["logout"])).toMatchObject({ status: 0 });
    expect((await call({ bearer: secret }, "GET", "/me")).status).toBe(401);
    expect(get(settings, "logins.json")).not.toContain(secret);
    expect(await laptop.run(work, ["logout"])).toMatchObject({ status: 2 });
    expect((await laptop.run(work, ["push"])).err).toContain(`Run \`lynxp login --server ${server.url}\``);
  }, 120_000);

  it("opens a read link for one command, and never saves it", async () => {
    const shared = await collection(rt, me.id, { name: "Shared" });
    const { id, version } = await item(me.session, shared, skill("shared-skill", file("run.sh", "echo hi\n", true)));
    const { secret } = (await call(me.session, "POST", "/tokens", { json: { name: "For a friend", role: "read_link", scope: "collection", collectionId: shared, expiresInDays: 1 } })).body;
    const friend = machine();
    const folder = friend.project("theirs");
    const link = `${server.url}/share#${secret}`;

    // Files of someone else: nobody is here to ask, so the answer is no
    const refused = await friend.run(folder, ["pull", link]);
    expect(refused).toMatchObject({ status: 2 });
    expect(refused.err).toContain("run.sh");
    expect(refused.err).toContain(`${id}@${version} --to .agents/skills/shared-skill --allow-commands\``);
    expect(tree(folder)).toEqual({});

    expect(await friend.run(folder, ["pull", link, `${id}@${version}`, "--allow-commands"])).toMatchObject({ status: 0 });
    expect(Object.keys(tree(folder))).toEqual([".agents/skills/shared-skill/SKILL.md", ".agents/skills/shared-skill/run.sh", ".lynxprompt/items.json"]);
    expect(JSON.stringify(tree(friend.home))).not.toContain(secret);
    expect(JSON.stringify(tree(folder))).not.toContain(secret);
  }, 60_000);

  it("names commands that a shell runs as they stand", async () => {
    const one = machine();
    await signIn(one);
    const folder = one.project("odd names");
    const { id } = await item(me.session, me.personal, writeZip([file("it's mine.md", "One\n")]), "instructions");
    const place = ".claude/commands/it's mine.md";
    expect(await one.run(folder, ["pull", id, "--to", place])).toMatchObject({ status: 0 });
    expect(await one.run(folder, ["pull", id, "-g", "--to", `~/${place}`])).toMatchObject({ status: 0 });
    put(folder, { [place]: "Mine\n" });
    put(one.home, { [place]: "Edited\n" });
    await call(me.session, "POST", `/items/${id}/versions`, { meta: { baseVersion: 1, baseCollectionId: me.personal, deleted: [] }, archive: writeZip([file("it's mine.md", "Two\n")]) });
    const { err, status } = await one.run(join(folder, ".claude"), ["pull", "-g", id]);
    expect(status).toBe(2);
    const command = /Then `lynxp ([^`]*)`/.exec(err)![1];
    await promisify(exec)(`"${process.execPath}" "${CLI}" ${command}`, { cwd: join(folder, ".claude"), env: one.env as unknown as NodeJS.ProcessEnv });
    expect([get(one.home, place), get(folder, place)]).toEqual(["Two\n", "Mine\n"]);
  }, 60_000);

  it("installs a public item without a login", async () => {
    await rt.db.user.update({ where: { id: me.id }, data: { canPublish: true } });
    const open = await collection(rt, me.id, { name: "Open" });
    const { id } = await item(me.session, open, writeZip([file("AGENTS.md", "Use tabs.\n")]), "instructions");
    await publicNow(rt, open);
    const guest = machine();
    const folder = guest.project("guest");
    // Nobody but the owner learns the place, so it is a guess that needs a yes
    expect((await guest.run(folder, ["pull", `${server.url}/c/${open}/${id}`])).err).toContain(`\`lynxp pull ${server.url}/c/${open}/${id} --to AGENTS.md\``);
    const done = await guest.run(folder, ["pull", `${server.url}/c/${open}/${id}`, "--to", "AGENTS.md"]);
    expect(done, done.err).toMatchObject({ status: 0 });
    expect(get(folder, "AGENTS.md")).toBe("Use tabs.\n");
    expect(server.seen.at(-1)!.authorization).toBeUndefined();

    // Nothing of a machine goes there: a change needs a review in the browser
    const writer = machine({ LYNXPROMPT_TOKEN: (await token(rt, me.id, "write")).bearer! });
    const mine = writer.project("mine");
    put(mine, { "AGENTS.md": "Use spaces.\n" });
    const refused = await writer.run(mine, ["push", "AGENTS.md", "--item", id, "--yes"]);
    expect(refused).toMatchObject({ status: 2 });
    expect(refused.err).toContain("everyone can read the collection Open");
    expect((await writer.run(mine, ["push", "AGENTS.md", "--collection", "Open", "--yes"])).err).toContain("everyone can read");
  }, 60_000);

  it("says what to do with a token that was revoked, and keeps the files", async () => {
    const access = await token(rt, me.id, "write");
    const m = machine({ LYNXPROMPT_TOKEN: access.bearer! });
    const folder = m.project("p");
    put(folder, { "AGENTS.md": "One\n" });
    expect(await m.run(folder, ["push", "AGENTS.md"])).toMatchObject({ status: 0 });
    await call(me.session, "DELETE", `/tokens/${access.id}`);
    const before = tree(folder);
    for (const args of [["pull"], ["push"], ["status"], ["diff"]]) {
      put(folder, { "AGENTS.md": "Two\n" });
      const got = await m.run(folder, [...args, "--json"]);
      expect(got, args[0]).toMatchObject({ status: 2, json: { ok: false, error: { code: "invalid_credential" } } });
    }
    expect(tree(folder)).toEqual({ ...before, "AGENTS.md": "Two\n" });
    expect((await m.run(folder, ["logout"])).err).toContain("LYNXPROMPT_TOKEN");
  }, 60_000);

  it("gives a machine only what the person chose for it", async () => {
    const [reader, one] = [machine(), machine()];
    const shared = await collection(rt, me.id, { name: "Shared" });
    const mine = await item(me.session, me.personal, skill("only-mine"));
    const theirs = await item(me.session, shared, skill("only-shared"));
    expect((await signIn(reader, ["--read-only"])).out).toContain("may read all collections");
    const folder = reader.project("p");
    expect(await reader.run(folder, ["pull", mine.id])).toMatchObject({ status: 0 });
    put(folder, { "GEMINI.md": "x\n" });
    expect(await reader.run(folder, ["push", "GEMINI.md", "--json"])).toMatchObject({ status: 2, json: { error: { code: "read_only" } } });

    expect((await signIn(one, ["--collection", shared])).out).toContain(`may read and write the collection ${shared}`);
    const place = one.project("p");
    expect(await one.run(place, ["pull", theirs.id])).toMatchObject({ status: 0 });
    expect(await one.run(place, ["pull", mine.id])).toMatchObject({ status: 2 });
    put(place, { "AGENTS.md": "x\n" });
    // Something new goes to the one collection that this login has
    expect(await one.run(place, ["push", "AGENTS.md", "--json"])).toMatchObject({ status: 0, json: { items: [{ result: "created" }] } });
    expect((await call(me.session, "GET", `/items?collection=${shared}`)).body.data.map((i: { name: string }) => i.name).sort()).toEqual(["AGENTS.md", "only-shared"]);
  }, 60_000);
});
