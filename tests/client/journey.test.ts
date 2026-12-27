// @vitest-environment node
import { exec, spawnSync } from "node:child_process";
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
    expect(signed.err).toContain("type the code within 5 minutes:");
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
    expect(refused.err).toContain("Deleted here, so the new version will not have it: scripts/run.sh.");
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
    put(away, { [`${place}/SKILL.md`]: `${SKILL}Theirs.\n`, [`${place}/extra.md`]: "Extra\n" });
    expect(await desktop.run(away, ["push"])).toMatchObject({ status: 0 });
    for (const command of ["pull", "push"]) {
      const conflict = await laptop.run(work, [command]);
      expect(conflict, conflict.out).toMatchObject({ status: 2 });
      expect(conflict.err).toContain("changed here and on the server");
    }
    expect(get(work, `${place}/SKILL.md`)).toBe(`${SKILL}Mine.\n`);
    const kept = await laptop.run(work, ["pull", place, "--keep"]);
    expect(kept, kept.err).toMatchObject({ status: 0 });
    expect(kept.out).toContain(`Taken from the server:\n  ${place}/extra.md\n`);
    expect(get(work, `${place}/extra.md`)).toBe("Extra\n");
    expect((await laptop.run(work, ["pull", place, "--keep", "--json"])).json.items).toMatchObject([{ result: "kept", version: 3, written: [], removed: [] }]);
    expect(get(work, `${place}/SKILL.md`)).toBe(`${SKILL}Mine.\n`);
    expect((await laptop.run(work, ["push", "--json"])).json.items[0].version).toBe(4);
    expect(await desktop.run(away, ["pull", place, "--replace"])).toMatchObject({ status: 0 });
    expect(get(away, `${place}/SKILL.md`)).toBe(`${SKILL}Mine.\n`);

    // Sign out, which ends the token on the server
    const { logins } = JSON.parse(get(settings, "logins.json"));
    const secret = logins[server.url].token;
    expect(await laptop.run(work, ["logout"])).toMatchObject({ status: 0, out: expect.stringContaining("A browser that is signed in stays signed in.") });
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

    // Whoever got a link has no login, and none would help
    await rt.db.apiToken.updateMany({ where: { collectionId: shared, role: "read_link" }, data: { revokedAt: new Date() } });
    const ended = await friend.run(folder, ["pull", link]);
    expect([ended.status, ended.err.includes("If it is the one that you got, ask the person who sent it for a new one."), ended.err.includes("lynxp login")]).toEqual([2, true, false]);
  }, 60_000);

  it.skipIf(process.platform === "win32")("prints a difference that `patch` can apply", async () => {
    const who = await person(rt);
    const one = machine({ LYNXPROMPT_TOKEN: (await token(rt, who.id, "write")).bearer! });
    const folder = one.project("p");
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
    for (const [name, from, to] of [
      ["changed", lines, ["first", ...lines.slice(0, 4), ...lines.slice(6), "last"]], ["emptied", ["only"], []], ["filled", [], ["one", "two"]], ["cut", lines, lines.slice(3)],
    ] as [string, string[], string[]][]) {
      const text = (all: string[]) => all.map((l) => `${l}\n`).join("");
      const { id } = await item(who.session, who.personal, skill(name, file("a.txt", text(from))));
      const place = `.agents/skills/${name}`;
      expect(await one.run(folder, ["pull", id, "--to", place])).toMatchObject({ status: 0 });
      put(folder, { [`${place}/a.txt`]: text(to) });
      const { out } = await one.run(folder, ["diff", place]);
      put(folder, { [`${name}.server`]: text(from), [`${name}.patch`]: out });
      const ran = spawnSync("patch", ["-s", "-o", `${name}.out`, `${name}.server`, `${name}.patch`], { cwd: folder, encoding: "utf8" });
      expect([ran.status, get(folder, `${name}.out`)], `${name}: ${ran.stdout}${ran.stderr}${out}`).toEqual([0, text(to)]);
    }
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

  // A thrown error runs the cleanup, so only a process that is gone shows what a stop leaves
  it("keeps filled-in values from being sent after a pull was killed", async () => {
    const one = machine();
    await signIn(one);
    const hook = join(one.base, "kill.cjs");
    fs.writeFileSync(hook, `const fs = require("node:fs"), rename = fs.renameSync;
      fs.renameSync = (from, to) => { if (to.endsWith(process.env.KILL_AT)) process.kill(process.pid, "SIGKILL"); rename(from, to); };
      require("node:module").syncBuiltinESMExports();`);
    const [A, B] = [".agents/skills/tidy", ".claude/skills/tidy"];
    const template = "---\nname: tidy\ndescription: Tidies.\n---\n[[NAME]]\n";
    const { id } = await item(me.session, me.personal, writeZip([file("SKILL.md", template)]), "skill");
    /** Every file that holds the value after the pull was killed right before this file got its name. */
    const killedAt = async (folder: string, end: string) => {
      expect((await one.run(folder, ["pull", id, "--to", A, "--to", B])).status).toBe(0);
      const ran = await one.run(folder, ["pull", id, "--vars", "NAME=LocalValue"], { KILL_AT: join(end), NODE_OPTIONS: `--require ${JSON.stringify(hook)}` });
      expect([ran.status === 0, ran.out, ran.err]).toEqual([false, "", ""]);
      return Object.entries(tree(folder)).filter(([, text]) => text.includes("LocalValue")).map(([path]) => path).sort();
    };

    // Before the tracking file names the places, no file holds one
    const early = one.project("early");
    expect(await killedAt(early, "items.json")).toEqual([]);
    expect([Object.keys(tree(early)).some((path) => path.endsWith(".tmp")), get(early, ".lynxprompt/items.json").includes("filled")]).toEqual([true, false]);

    const late = one.project("late");
    const [done, left, ...more] = await killedAt(late, `${B}/SKILL.md`);
    expect([done, left.startsWith(`${B}/.lynxp-`), more]).toEqual([`${A}/SKILL.md`, true, []]);
    const moved = join(one.base, "moved");
    fs.renameSync(late, moved);
    const refused = await one.run(moved, ["push", A]);
    expect([refused.status, refused.err.includes("filled in")]).toEqual([2, true]);
    const held = () => JSON.parse(get(moved, ".lynxprompt/items.json")).items[0].filled;
    // The reset takes the values out of the two files, and only says where the third one is
    const reset = await one.run(moved, ["pull", id, "--to", A, "--to", B, "--replace"]);
    expect([reset.err.includes(left), reset.err.includes("Look at it before you delete it")]).toEqual([true, true]);
    expect([get(moved, `${A}/SKILL.md`), get(moved, `${B}/SKILL.md`), get(moved, left).includes("LocalValue"), held()]).toEqual([template, template, true, [B]]);
    fs.rmSync(join(moved, left));
    await one.run(moved, ["pull", id, "--replace"]);
    expect(held()).toBeUndefined();
  }, 60_000);

  it("tells what it saved when the network fails after that", async () => {
    const who = await person(rt);
    const one = machine({ LYNXPROMPT_TOKEN: (await token(rt, who.id, "write")).bearer! });
    const folder = one.project("p");
    put(folder, { "AGENTS.md": "a", "CLAUDE.md": "b" });
    let posts = 0;
    server.before = (request) => { if (request.method !== "POST" || ++posts < 2) return false; request.socket.destroy(); return true; };
    const got = await one.run(folder, ["push", "AGENTS.md", "CLAUDE.md", "--json"]).finally(() => { server.before = null; });
    expect(got).toMatchObject({ status: 2, json: { ok: false, error: { code: "network" }, at: "CLAUDE.md", items: [{ result: "created", targets: ["AGENTS.md"], version: 1 }], refused: [] } });
    expect(got.json.items[0].id).toBe(JSON.parse(get(folder, ".lynxprompt/items.json")).items[0].id);
  }, 60_000);

  it("compares nothing with an item that the server does not show", async () => {
    const who = await person(rt);
    const one = machine({ LYNXPROMPT_TOKEN: (await token(rt, who.id, "write")).bearer! });
    const folder = one.project("p");
    const { id } = await item(who.session, who.personal, skill("gone"));
    expect(await one.run(folder, ["pull", id])).toMatchObject({ status: 0 });
    await rt.db.item.delete({ where: { id } });
    const got = await one.run(folder, ["diff"]);
    expect(got.out).toContain(".agents/skills/gone: not compared");
    expect(got.out).not.toContain("No differences");
  }, 60_000);

  it("loses no link when two commands run at once in one folder", async () => {
    const who = await person(rt);
    const one = machine({ LYNXPROMPT_TOKEN: (await token(rt, who.id, "write")).bearer! });
    const folder = one.project("p");
    const a = await item(who.session, who.personal, skill("tidy"));
    const b = await item(who.session, who.personal, writeZip([file("AGENTS.md", "x")]), "instructions");
    put(folder, { ".lynxprompt/x": "" });
    for (let round = 0; round < 3; round++) {
      for (const path of [".agents", "AGENTS.md", ".lynxprompt/items.json"]) fs.rmSync(join(folder, path), { recursive: true, force: true });
      const got = await Promise.all([one.run(folder, ["pull", a.id, "--to", ".agents/skills/tidy"]), one.run(folder, ["pull", b.id, "--to", "AGENTS.md"])]);
      const done = [a.id, b.id].filter((_, i) => got[i].status === 0);
      expect(done.length).toBeGreaterThan(0);
      expect(JSON.parse(get(folder, ".lynxprompt/items.json")).items.map((e: { id: string }) => e.id).sort()).toEqual(done.sort());
      for (const { status, err } of got) if (status !== 0) expect(err).toContain("Run the command again");
    }
    expect(fs.readdirSync(join(folder, ".lynxprompt")).sort()).toEqual(["items.json", "x"]);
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
    // This machine is set up for another server, and the same command still brings the newest version
    const lost = await guest.run(folder, ["status"], { LYNXPROMPT_API_URL: "https://lynxprompt.example" });
    expect([lost.status, lost.err.includes("`lynxp pull \"<address>\"` needs neither")], lost.err).toEqual([2, true]);
    expect((await call(me.session, "POST", `/items/${id}/versions`, { meta: { baseVersion: 1, baseCollectionId: open, deleted: [], publicReviewed: true }, archive: writeZip([file("AGENTS.md", "Use two spaces.\n")]) })).status).toBe(201);
    expect(await guest.run(folder, ["pull", `${server.url}/c/${open}/${id}`])).toMatchObject({ status: 0 });
    expect(get(folder, "AGENTS.md")).toBe("Use two spaces.\n");

    // Nothing of a machine goes there: a change needs a review in the browser
    const writer = machine({ LYNXPROMPT_TOKEN: (await token(rt, me.id, "write")).bearer! });
    const mine = writer.project("mine");
    put(mine, { "AGENTS.md": "Use spaces.\n" });
    const refused = await writer.run(mine, ["push", "AGENTS.md", "--item", id, "--yes"]);
    expect(refused).toMatchObject({ status: 2 });
    expect(refused.err).toContain("everyone can read the collection Open");
    expect((await writer.run(mine, ["push", "AGENTS.md", "--collection", "Open", "--yes"])).err).toContain("everyone can read");
  }, 60_000);

  it("names the variable that holds a read link which does not work", async () => {
    const m = machine({ LYNXPROMPT_TOKEN: `lpr_${"c".repeat(64)}` });
    const got = await m.run(m.project("p"), ["pull", "some-name", "--json"]);
    expect(got).toMatchObject({ status: 2, json: { error: { code: "invalid_credential" } } });
    expect([got.json.error.message.includes("If it is the one that you got, ask the person who sent it"), got.json.error.message.includes("LYNXPROMPT_TOKEN"), got.json.error.message.includes("mistyped")]).toEqual([true, true, true]);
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
      // The variable wins over a login, so a login would change nothing
      const { message } = got.json.error;
      expect([message.includes("LYNXPROMPT_TOKEN"), message.includes(`${server.url}/settings`), message.includes("lynxp login"), message.includes("mistyped")]).toEqual([true, true, false, true]);
    }
    expect(tree(folder)).toEqual({ ...before, "AGENTS.md": "Two\n" });
    expect((await m.run(folder, ["logout"])).err).toContain("LYNXPROMPT_TOKEN");
  }, 60_000);

  it("names the account in status, and does not call a login good that has ended", async () => {
    const who = await person(rt);
    const access = await token(rt, who.id, "write");
    const m = machine({ LYNXPROMPT_TOKEN: access.bearer! });
    const folder = m.project("p");
    const account = async (name: string | null) => {
      await rt.db.user.update({ where: { id: who.id }, data: { name } });
      return [(await m.run(folder, ["status"])).out.split("\n")[0], (await m.run(folder, ["status", "--json"])).json.account];
    };
    expect(await account("Ann")).toEqual([`${server.url}, signed in as Ann`, "Ann"]);
    expect(await account(null)).toEqual([`${server.url}, signed in`, null]);
    await call(who.session, "DELETE", `/tokens/${access.id}`);
    expect(await m.run(folder, ["status", "--json"])).toMatchObject({ status: 2, json: { ok: false, error: { code: "invalid_credential" } } });
    const nobody = machine();
    expect(await nobody.run(nobody.project("p"), ["status", "--json"])).toMatchObject({ status: 0, json: { signedIn: false, readLink: false, account: null } });
    // A read link is no login of the person who uses it
    const { secret } = (await call(who.session, "POST", "/tokens", { json: { name: "Colleague", role: "read_link", scope: "collection", collectionId: await collection(rt, who.id, { name: "Team" }), expiresInDays: 1 } })).body;
    const guest = machine({ LYNXPROMPT_TOKEN: secret });
    expect((await guest.run(guest.project("p"), ["status"])).out.split("\n")[0]).toBe(`${server.url}, with a read link`);
    expect(await guest.run(guest.project("p"), ["status", "--json"])).toMatchObject({ status: 0, json: { signedIn: false, readLink: true, account: null } });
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
    expect(await reader.run(folder, ["push", "GEMINI.md", "--json"])).toMatchObject({ status: 2, json: { error: { code: "read_only", message: `The login of this machine may only read. Run \`lynxp login --server ${server.url}\` for one that may write.` } } });

    expect((await signIn(one, ["--collection", shared])).out).toContain(`may read and write the collection ${shared}`);
    const place = one.project("p");
    expect(await one.run(place, ["pull", theirs.id])).toMatchObject({ status: 0 });
    expect(await one.run(place, ["pull", mine.id])).toMatchObject({ status: 2 });
    put(place, { "AGENTS.md": "x\n" });
    // Something new goes to the one collection that this login has
    expect(await one.run(place, ["push", "AGENTS.md", "--json"])).toMatchObject({ status: 0, json: { items: [{ result: "created" }] } });
    expect((await call(me.session, "GET", "/items", { query: { collection: shared } })).body.data.map((i: { name: string }) => i.name).sort()).toEqual(["AGENTS.md", "only-shared"]);
  }, 60_000);
});
