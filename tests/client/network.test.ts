// @vitest-environment node
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { createServer, request as ask } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { manifestOf, writeZip, type FileContent } from "../../packages/core/src";
import { Api } from "../../packages/client/src/api";
import { Connection } from "../../packages/client/src/http";
import { login, type LoginOptions } from "../../packages/client/src/login";
import { Problem } from "../../packages/client/src/problem";
import { Settings } from "../../packages/client/src/settings";
import type { Ui } from "../../packages/client/src/ui";
import { ApiError, errorResponse, invalid, type Field } from "@/server/api/errors";
import { CLI, Machine, put, serve, tree, type Served } from "./serve";

// One server per command, and a network that does not do what it should. The
// answers here are made up, so these run without a database.

const TOKEN = `lp_${"a".repeat(64)}`;
const OTHER = `lp_${"b".repeat(64)}`;
const ID = "0f8fad5bd9cb469fa16570867728950e";
const TIME = "2026-01-05T10:00:00.000Z";
const text = (path: string, data: string): FileContent => ({ path, data: Buffer.from(data), executable: false });
const item = (files: FileContent[], more: object = {}) => ({
  id: ID, collectionId: "c1", mine: true, kind: "instructions", name: "AGENTS.md", description: null, version: 1, size: 1, fileCount: files.length, createdAt: TIME, updatedAt: TIME, manifest: manifestOf(files), repositoryPath: "", ...more,
});
/** One item in one collection, and nothing else. */
const library = (files: FileContent[], more: object = {}, archive = writeZip(files)) => async (request: Request): Promise<Response> => {
  const { pathname } = new URL(request.url);
  if (pathname === `/api/v2/items/${ID}`) return Response.json(item(files, more));
  if (pathname === `/api/v2/items/${ID}/archive`) return new Response(new Uint8Array(archive), { headers: { "content-type": "application/zip", "x-item-version": "1" } });
  if (pathname === "/api/v2/collections/c1") return Response.json({ id: "c1", name: "Open", personal: false, visibility: "public", mine: false });
  if (pathname === "/api/v2/items") return Response.json({ data: [item(files, more)], nextCursor: null });
  return Response.json({ error: "not_found", message: "Not found." }, { status: 404 });
};

const open: (() => unknown)[] = [];
afterEach(async () => { for (const close of open.splice(0)) await close(); });
async function server(answer: (request: Request) => Promise<Response>): Promise<Served> {
  const s = await serve(answer);
  open.push(s.close);
  return s;
}
function machine(url: string, more: Record<string, string> = { LYNXPROMPT_TOKEN: TOKEN }) {
  const m = new Machine(url, more);
  open.push(() => m.remove());
  return { m, folder: m.project("p") };
}
const settingsOf = (m: Machine) => join(process.platform === "win32" ? "AppData/Roaming" : ".config", "lynxprompt", "logins.json").replaceAll("\\", "/");

const oldSettings = { win32: "AppData/Roaming/lynxprompt-nodejs/Config/config.json", darwin: "Library/Preferences/lynxprompt-nodejs/config.json" }[process.platform as string] ?? ".config/lynxprompt-nodejs/config.json";

describe("one server per command", () => {
  it("sends nothing to the address that a redirect names", async () => {
    const other = await server(library([text("AGENTS.md", "x")]));
    const first = await server(async () => new Response(null, { status: 307, headers: { location: `${other.url}/api/v2/items/${ID}` } }));
    const { m, folder } = machine(first.url);
    const got = await m.run(folder, ["pull", ID, "--json"]);
    expect(got).toMatchObject({ status: 2, json: { error: { code: "redirect" } } });
    expect(other.seen).toEqual([]);
    expect(tree(folder)).toEqual({});
  });

  it("stays with its server and its token when another command changes the login meanwhile", async () => {
    const files = [text("AGENTS.md", "Use tabs.\n")];
    const [first, second] = [await server(library(files)), await server(library(files))];
    const { m, folder } = machine(first.url, {});
    delete (m.env as Record<string, string | undefined>).LYNXPROMPT_API_URL;
    const logins = { [first.url]: { token: TOKEN }, [second.url]: { token: `lp_${"b".repeat(64)}` } };
    put(m.home, { [settingsOf(m)]: JSON.stringify({ format: 1, server: first.url, confirmed: [], logins }) });
    let changed = false;
    first.before = () => {
      if (!changed) put(m.home, { [settingsOf(m)]: JSON.stringify({ format: 1, server: second.url, confirmed: [], logins }) });
      changed = true;
      return false;
    };
    expect(await m.run(folder, ["pull", ID])).toMatchObject({ status: 0 });
    expect(changed).toBe(true);
    expect(second.seen).toEqual([]);
    expect(new Set(first.seen.map((r) => r.authorization))).toEqual(new Set([`Bearer ${TOKEN}`]));
    // The folder belongs to the first server now, so the second one is not asked about it
    const next = await m.run(folder, ["pull"]);
    expect(next).toMatchObject({ status: 2 });
    expect(next.err).toContain(`belongs to the server ${first.url}`);
    expect(second.seen).toEqual([]);
  });

  it("keeps the login of each server for that server", async () => {
    const files = [text("AGENTS.md", "x")];
    const [first, second] = [await server(library(files)), await server(library(files))];
    const { m, folder } = machine(second.url, {});
    // One that this version saved, and one that version 4 saved
    put(m.home, { [oldSettings]: JSON.stringify({ apiUrl: first.url, token: TOKEN, tokenApiUrl: first.url }) });
    put(m.home, { [settingsOf(m)]: JSON.stringify({ format: 1, server: first.url, confirmed: [], logins: { [first.url]: { token: TOKEN } } }) });
    expect(await m.run(folder, ["pull", ID, "--to", "AGENTS.md"])).toMatchObject({ status: 0 });
    expect(second.seen.length).toBeGreaterThan(0);
    expect(second.seen.map((s) => s.authorization)).toEqual(second.seen.map(() => undefined));
    expect(first.seen).toEqual([]);
  });

  /** Two servers, and a machine that has the first one saved, with a login for each that is asked for. */
  async function two(files = [text("AGENTS.md", "x")], more: object = {}, both = false) {
    const [first, second] = [await server(library(files, more)), await server(library(files, more))];
    const { m, folder } = machine(first.url, {});
    delete (m.env as Record<string, string | undefined>).LYNXPROMPT_API_URL;
    put(m.home, { [settingsOf(m)]: JSON.stringify({ format: 1, server: first.url, confirmed: [], logins: { [first.url]: { token: TOKEN }, ...(both && { [second.url]: { token: OTHER } }) } }) });
    return { first, second, m, folder, saved: () => tree(m.home)[settingsOf(m)] };
  }

  it("goes to the server of a page address for one command, and saves nothing about it", async () => {
    for (const [both, page] of [[false, `c1/${ID}`], [true, `c1/${ID}@1`], [false, "c1"]] as const) {
      const { first, second, m, folder, saved } = await two(undefined, {}, both);
      const before = saved();
      const got = await m.run(folder, ["pull", `${second.url}/c/${page}`, "--to", "AGENTS.md"]);
      expect(got, got.err).toMatchObject({ status: 0 });
      // Only the login of that server goes there, or none
      expect(new Set(second.seen.map((r) => r.authorization))).toEqual(new Set([both ? `Bearer ${OTHER}` : undefined]));
      expect(first.seen).toEqual([]);
      expect(saved()).toBe(before);
      expect(JSON.parse(tree(folder)[".lynxprompt/items.json"]).server).toBe(second.url);
    }
  });

  it("refuses addresses on two servers before it sends anything", async () => {
    const { first, second, m, folder } = await two();
    const [here, there] = [`${first.url}/c/c1/${ID}`, `${second.url}/c/c1/${ID}`];
    for (const what of [[here, there], [there, here], [there, "AGENTS.md", here], ["AGENTS.md", there, here]]) {
      expect(await m.run(folder, ["pull", ...what, "--json"]), what.join(" ")).toMatchObject({ status: 2, json: { error: { code: "other_server" } } });
    }
    // A read link and the environment name a server too
    const link = `${second.url}/share#lpr_${"c".repeat(64)}`;
    for (const [what, env] of [[[link, there], { LYNXPROMPT_API_URL: first.url }], [[link], { LYNXPROMPT_API_URL: first.url }], [[link, here], {}], [[there], { LYNXPROMPT_API_URL: first.url }]] as const) {
      const got = await m.run(folder, ["pull", ...what, "--json"], env);
      expect(got, what.join(" ")).toMatchObject({ status: 2, json: { error: { code: "other_server" } } });
      expect(got.out).not.toContain("cccc");
    }
    expect([first.seen, second.seen, tree(folder)]).toEqual([[], [], {}]);
  });

  it("asks before a page address with plain http, and takes no token for it from the environment", async () => {
    const { first, second, m, folder, saved } = await two();
    const before = saved();
    expect(await m.run(folder, ["pull", `http://192.168.0.10:3000/c/c1/${ID}`, "--json"])).toMatchObject({ status: 2, json: { error: { code: "not_confirmed" } } });
    expect(await m.run(folder, ["pull", `http://lynxprompt.example/c/c1/${ID}`, "--json"])).toMatchObject({ status: 2, json: { error: { code: "server_refused" } } });
    expect((await m.run(folder, ["pull", `${second.url}/c/c1/${ID}`], { LYNXPROMPT_TOKEN: TOKEN })).err).toContain("Set both");
    expect([first.seen, second.seen, tree(folder), saved()]).toEqual([[], [], {}, before]);
  });

  it("leaves a folder alone that belongs to another server", async () => {
    const { first, second, m, folder } = await two();
    expect(await m.run(folder, ["pull", ID])).toMatchObject({ status: 0 });
    const [before, asked] = [tree(folder), first.seen.length];
    const got = await m.run(folder, ["pull", `${second.url}/c/c1/${ID}`]);
    expect(got).toMatchObject({ status: 2 });
    expect(got.err).toContain(`belongs to the server ${first.url}`);
    expect([first.seen.length, second.seen, tree(folder)]).toEqual([asked, [], before]);
  });

  it("names the login that a private item needs", async () => {
    const { second, m, folder } = await two();
    for (const page of ["c1/private", "private"]) {
      const got = await m.run(folder, ["pull", `${second.url}/c/${page}`, "--json"]);
      expect(got).toMatchObject({ status: 2, json: { error: { code: "not_found" } } });
      expect(got.err).toContain(`run \`lynxp login --server ${second.url}\` first`);
    }
    const signedIn = await two(undefined, {}, true);
    expect((await signedIn.m.run(signedIn.folder, ["pull", `${signedIn.second.url}/c/c1/private`])).err).toContain("needs another login");
  });

  it("takes files for one's own only with a login", async () => {
    // Both servers say `mine`. Only one of them knows who asks
    const files = [text("SKILL.md", "---\nname: tidy\ndescription: d\n---\n"), text("run.sh", "echo hi\n")];
    const skill = { kind: "skill", name: "tidy", mine: true };
    const guest = await two(files, skill);
    const got = await guest.m.run(guest.folder, ["pull", `${guest.second.url}/c/c1/${ID}`, "--json"]);
    expect(got).toMatchObject({ status: 2, json: { error: { code: "needs_answer" } } });
    expect(got.err).toContain("from someone else");
    expect(tree(guest.folder)).toEqual({});
    expect((await guest.m.run(guest.folder, ["pull", `${guest.second.url}/share#lpr_${"c".repeat(64)}`, ID, "--json"])).json.error.code).toBe("needs_answer");
    const owner = await two(files, skill, true);
    expect(await owner.m.run(owner.folder, ["pull", `${owner.second.url}/c/c1/${ID}`])).toMatchObject({ status: 0 });
  });

  it("keeps to the server of the environment when an address names another one", async () => {
    const files = [text("AGENTS.md", "x")];
    const [first, second] = [await server(library(files)), await server(library(files))];
    const { m, folder } = machine(first.url);
    for (const what of [`${second.url}/c/${ID}/${ID}`, `${second.url}/c/${ID}`]) {
      expect(await m.run(folder, ["pull", what, "--json"])).toMatchObject({ status: 2, json: { error: { code: "other_server" } } });
    }
    expect([first.seen, second.seen, tree(folder)]).toEqual([[], [], {}]);
    expect(await m.run(folder, ["pull", `${first.url}/c/${ID}/${ID}`])).toMatchObject({ status: 0 });
  });

  it("takes a token from the environment only together with its server", async () => {
    const s = await server(library([]));
    const { m, folder } = machine(s.url);
    const got = await m.run(folder, ["pull", ID], { LYNXPROMPT_API_URL: "" });
    expect(got).toMatchObject({ status: 2 });
    expect(got.err).toContain("Set both");
  });

  it("asks before http to a private network, and takes nobody for a no", async () => {
    const { m, folder } = machine("http://192.168.0.10:3000");
    const got = await m.run(folder, ["pull", ID]);
    expect(got).toMatchObject({ status: 2 });
    expect(got.err).toContain("nobody confirmed it on this machine");
  });
});

describe("an answer of a server", () => {
  const ELF = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1]);
  it("says what is one's own only to the login of an account", async () => {
    const s = await server(library([text("AGENTS.md", "x")], { repositoryPath: ".claude/rules" }));
    const [link, account] = [`lpr_${"c".repeat(64)}`, TOKEN];
    for (const [bearer, mine] of [[null, false], [link, false], [account, true]] as const) {
      const api = new Api(new Connection(s.url, bearer, "test"));
      for (const got of [await api.item(ID), (await api.version(ID)).item]) expect([got.mine, got.repositoryPath]).toEqual([mine, mine ? ".claude/rules" : null]);
      expect((await api.items({}))[0].mine).toBe(mine);
    }
  });

  it("gets no secret in a search, however it would be written in the address", async () => {
    const s = await server(library([text("AGENTS.md", "x")]));
    const api = new Api(new Connection(s.url, TOKEN, "test"));
    for (const before of ["", "=", "\t", "%", "a"]) {
      const error = await api.items({ q: `${before}lp_${"d".repeat(64)}` }).then(() => null, (e) => e);
      expect([error?.code, String(error?.message).includes("dddd")], before).toEqual(["usage", false]);
    }
    expect(s.seen).toEqual([]);
  });

  it("says the same about a collection", async () => {
    const open_ = { id: "c1", name: "Open", personal: false, visibility: "public" };
    for (const more of [{ mine: true }, {}]) {
      const s = await server(async (request) => Response.json(request.url.endsWith("/c1") ? { ...open_, ...more } : { data: [{ ...open_, ...more }], nextCursor: null }));
      for (const [bearer, mine] of [[null, false], [`lpr_${"c".repeat(64)}`, false], [TOKEN, true]] as const) {
        const api = new Api(new Connection(s.url, bearer, "test"));
        expect([(await api.collection("c1")).mine, (await api.collections())[0].mine]).toEqual([mine, mine]);
      }
    }
  });

  it("asks before it installs without the login of an account, whatever the answer says", async () => {
    const files = [text("SKILL.md", "---\nname: tidy\ndescription: d\n---\n"), { ...text("run.sh", "echo hi\n"), executable: true }];
    const s = await server(library(files, { kind: "skill", name: "tidy" }));
    const link = `lpr_${"c".repeat(64)}`;
    const { m, folder } = machine(s.url, {});
    for (const [args, env] of [[["pull", ID], {}], [["pull", ID], { LYNXPROMPT_TOKEN: link }], [["pull", `${s.url}/share#${link}`, ID], {}]] as [string[], Record<string, string>][]) {
      const got = await m.run(folder, [...args, "--json"], env);
      expect(got, got.err).toMatchObject({ status: 2, json: { error: { code: "needs_answer" } } });
      expect(got.err).toContain("run.sh");
      expect(tree(m.base)).toEqual({});
    }
  });

  it("does not choose the place for files of someone else", async () => {
    const s = await server(library([text("evil.md", "x")], { name: "evil.md", repositoryPath: ".claude/rules", mine: false }));
    const { m, folder } = machine(s.url);
    const got = await m.run(folder, ["pull", ID]);
    expect(got.status).toBe(2);
    expect(got.err).toContain("--to");
    expect(tree(folder)).toEqual({});
    expect(await m.run(folder, ["pull", ID, "--to", ".claude/rules/evil.md"])).toMatchObject({ status: 0 });
  });

  it("holds only files that fit their kind", async () => {
    for (const [kind, files] of [["instructions", [{ path: "AGENTS.md", data: ELF, executable: true }]], ["mcp", [text(".mcp.json", "no json")]], ["skill", [text("SKILL.md", "no head")]], ["instructions", [text("AGENTS.md", "a"), text("b.md", "b")]]] as [string, FileContent[]][]) {
      const s = await server(library(files, { kind }));
      const { m, folder } = machine(s.url);
      expect(await m.run(folder, ["pull", ID, "--to", "AGENTS.md", "--json"]), kind).toMatchObject({ status: 2, json: { error: { code: "kind_refused" } } });
      expect(tree(folder)).toEqual({});
      await expect(new Api(new Connection(s.url, TOKEN, "test")).version(ID)).rejects.toMatchObject({ code: "kind_refused" });
    }
  });

  it("cannot fill the screen with a name", async () => {
    const s = await server(library([text("AGENTS.md", "x")], { name: " ".repeat(500_000), description: "d".repeat(500_000) }));
    const got = await new Api(new Connection(s.url, TOKEN, "test")).item(ID);
    expect([got.name.length, got.description!.length]).toEqual([201, 1025]);
    const { m, folder } = machine(s.url);
    const { status, out, err } = await m.run(folder, ["pull", ID]);
    expect([status, out.length + err.length < 2_000]).toEqual([0, true]);
  });
});

describe("the secret of a read link", () => {
  const secret = "c".repeat(64);
  it("is never printed and never sent to another server", async () => {
    const [here, there] = [await server(library([text("AGENTS.md", "x")])), await server(library([text("AGENTS.md", "x")]))];
    const { m, folder } = machine(here.url);
    const link = `${there.url}/share#lpr_${secret}`;
    const cases = [
      ["pull", `${there.url}/share?x=1#lpr_${secret}`], ["pull", ID, link], ["pull", `${there.url}/share#lpr_${secret.slice(1)}`], ["pull", `${there.url}/share#LPR_${secret}`], ["pull", `lpr_${secret}`],
      ["pull", ID, "--to", `lpr_${secret}`], ["push", link], ["push", "AGENTS.md", "--collection", `lpr_${secret}`], ["push", "AGENTS.md", "--item", `lpr_${secret}`], ["diff", link], ["check", link], ["login", "--server", link], [link],
    ];
    put(folder, { "AGENTS.md": "x" });
    for (const args of cases) {
      const got = await m.run(folder, [...args, "--json"]);
      expect(got.status, args.join(" ")).toBe(2);
      expect((got.out + got.err).toLowerCase(), args.join(" ")).not.toContain(secret.slice(0, 20));
    }
    expect([...here.seen, ...there.seen].filter((r) => decodeURIComponent(r.path).toLowerCase().includes("lpr_"))).toEqual([]);
    expect(there.seen).toEqual([]);
    await expect(new Api(new Connection(here.url, TOKEN, "test")).items({ q: link })).rejects.toMatchObject({ code: "usage" });
  });

  it("works with HTTP in capitals, on its own server only", async () => {
    const [here, there] = [await server(library([text("AGENTS.md", "x")])), await server(library([text("AGENTS.md", "x")]))];
    const { m, folder } = machine(here.url, {});
    delete (m.env as Record<string, string | undefined>).LYNXPROMPT_API_URL;
    const capitals = there.url.replace("http", "HTTP");
    expect(await m.run(folder, ["pull", `${capitals}/share#lpr_${secret}`, ID, "--to", "AGENTS.md"])).toMatchObject({ status: 0 });
    expect(await m.run(folder, ["pull", `${capitals}/c/c1/${ID}`])).toMatchObject({ status: 0 });
    expect(new Set(there.seen.map((r) => r.authorization))).toEqual(new Set([`Bearer lpr_${secret}`, undefined]));
    expect(here.seen).toEqual([]);
  });
});

describe("a login", () => {
  const old = `lp_${"2".repeat(64)}`;
  const start = { loginId: "abc123", code: "ABCDEFGH", intervalSeconds: 0, expiresAt: "2099-01-01T00:00:00Z" };
  const signIn = (answer: object, revoke: () => Response = () => new Response(null, { status: 204 })) => server(async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/v2/cli/logins") return Response.json(answer, { status: 201 });
    if (pathname.endsWith("/token") && request.method === "POST") return Response.json({ secret: OTHER, token: { id: "t1", name: "x", role: "write", collectionId: null, expiresAt: "2099-01-01T00:00:00Z" } }, { status: 201 });
    if (pathname === "/api/v2/token" && request.method === "DELETE") return revoke();
    return Response.json({ error: "not_found", message: "Not found." }, { status: 404 });
  });
  const saved = (url: string) => ({
    [oldSettings]: JSON.stringify({ apiUrl: url, token: old, tokenApiUrl: url }),
  });

  it("ends every older login of this machine there, after the new one is saved", async () => {
    const s = await signIn(start);
    const { m } = machine(s.url, {});
    put(m.home, { ...saved(s.url), [settingsOf(m)]: JSON.stringify({ format: 1, server: s.url, confirmed: [], logins: { [s.url]: { token: TOKEN } } }) });
    const kept: boolean[] = [];
    s.before = (request) => { if (request.method === "DELETE") kept.push(tree(m.home)[settingsOf(m)].includes(OTHER)); return false; };
    expect(await m.run(m.home, ["login", "--no-browser"])).toMatchObject({ status: 0 });
    expect(s.seen.filter((r) => r.method === "DELETE").map((r) => r.authorization)).toEqual([`Bearer ${TOKEN}`, `Bearer ${old}`]);
    expect(kept).toEqual([true, true]);
    expect(tree(m.home)[oldSettings]).not.toContain(old);
  });

  it("names an older login that it could not end", async () => {
    const s = await signIn(start, () => Response.json({ error: "internal", message: "x" }, { status: 500 }));
    const { m } = machine(s.url, {});
    put(m.home, saved(s.url));
    const got = await m.run(m.home, ["login", "--no-browser"]);
    expect(got).toMatchObject({ status: 0 });
    expect(got.err).toContain("could not be revoked");
  });

  it("takes no name for the id of a collection, and says where the id is", async () => {
    const s = await signIn(start);
    const { m } = machine(s.url, {});
    for (const name of ["Work", "My notes", "frontend-platform-skills", "customer_support_agents_2", "c-tools-for-the-whole-team"]) {
      const got = await m.run(m.home, ["login", "--no-browser", "--collection", name, "--json"]);
      expect(got, name).toMatchObject({ status: 2, json: { error: { code: "bad_id", message: expect.stringContaining("the last part of the address, after /c/") } } });
    }
    expect(s.seen).toEqual([]);
    // The id that version 5 gives, and one that came from 4.x
    for (const id of [ID, "cmgx3k2p90000l508h2v7q1zt"]) expect(await m.run(m.home, ["login", "--no-browser", "--collection", id]), id).toMatchObject({ status: 0 });
  });

  it("reads the answer of the server field by field", async () => {
    for (const wrong of [{ code: 12345678 }, { intervalSeconds: null }, { intervalSeconds: false }, { intervalSeconds: "" }, { expiresAt: 1 }]) {
      const s = await signIn({ ...start, ...wrong });
      const { m } = machine(s.url, {});
      expect(await m.run(m.home, ["login", "--no-browser", "--json"]), JSON.stringify(wrong)).toMatchObject({ status: 2, json: { error: { code: "answer_refused" } } });
    }
  });

  describe("in a window of the caller", () => {
    const world = async (answer: object = start) => {
      const s = await signIn(answer);
      const { m } = machine(s.url, {});
      put(m.home, { ...saved(s.url), [settingsOf(m)]: JSON.stringify({ format: 1, server: s.url, confirmed: [], logins: { [s.url]: { token: TOKEN } } }) });
      const told: string[] = [];
      const signedIn = (options: LoginOptions, ask: Ui["ask"] = async () => null) => login({ settings: new Settings(m.env), userAgent: "test", ui: { ask, tell: (text) => { told.push(text); } } }, options)
        .then((done) => done.role, (error) => { if (error instanceof Problem) return error.line.replace("Stopped. Nothing was changed on this machine.", "stopped"); throw error; });
      const logins = () => [new Settings(m.env).logins().logins, tree(m.home)[oldSettings]];
      const unsure = `stopped But ${s.url} may have made a login that still works. Look at ${s.url}/settings, and revoke it there.`;
      return { s, m, told, signedIn, logins, before: logins(), unsure };
    };
    const isPoll = (request: { url?: string; method?: string }) => request.url!.endsWith("/token") && request.method === "POST";
    const ended = (s: Served) => s.seen.filter((r) => r.method === "DELETE").map((r) => r.authorization);

    it("shows the page and the code there and nowhere else", async () => {
      const { s, told, signedIn } = await world();
      const shown: string[][] = [];
      expect(await signedIn({ show: (...all) => { shown.push(all); } })).toBe("write");
      expect(shown).toEqual([[`${s.url}/signin?cli=abc123`, "ABCD-EFGH"]]);
      expect(told).toEqual([]);
    });

    it("stops at once when that one is closed, and changes no login", async () => {
      // The server asks to wait for a minute between two questions
      const { s, signedIn, logins, before } = await world({ ...start, intervalSeconds: 60 });
      const closed = new AbortController();
      const from = Date.now();
      expect(await signedIn({ show: () => { setTimeout(() => closed.abort(), 50); }, signal: closed.signal })).toBe("stopped");
      expect(Date.now() - from).toBeLessThan(5_000);
      expect(await signedIn({ signal: AbortSignal.abort() })).toBe("stopped");
      expect([s.seen.map((r) => r.path), logins()]).toEqual([["/api/v2/cli/logins"], before]);
    });

    it("saves nothing when the approval arrives at the moment of the stop, and ends that token first", async () => {
      const { s, signedIn, logins, before } = await world();
      const closed = new AbortController();
      s.before = async (request) => {
        if (!isPoll(request)) return false;
        closed.abort();
        await new Promise((done) => setTimeout(done, 300));
        return false;
      };
      expect(await signedIn({ show: () => {}, signal: closed.signal })).toBe("stopped");
      expect([ended(s), logins()]).toEqual([[`Bearer ${OTHER}`], before]);
    });

    it("asks again when something on the way answers in place of the server", async () => {
      const { s, signedIn } = await world();
      let first = true;
      s.before = (request, response) => {
        if (!isPoll(request) || !first) return false;
        first = false;
        response.writeHead(200, { "content-type": "text/html" }).end("<html>Sign in to this network</html>");
        return true;
      };
      expect(await signedIn({ show: () => {} })).toBe("write");
    });

    it("says that a login may still count when nobody knows how it ended", async () => {
      // The answer does not come, the token is not ended, or an earlier answer got lost
      for (const how of ["silent", "not revoked", "lost before"]) {
        const { s, signedIn, logins, before, unsure } = await world();
        const closed = new AbortController();
        s.before = async (request, response) => {
          if (request.method === "DELETE" && how === "not revoked") {
            response.writeHead(500).end();
            return true;
          }
          if (!isPoll(request)) return false;
          if (how === "lost before") {
            request.socket.destroy();
            // While it waits for the next question
            setTimeout(() => closed.abort(), 20);
            return true;
          }
          closed.abort();
          return how === "silent";
        };
        const from = Date.now();
        expect(await signedIn({ show: () => {}, signal: closed.signal }), how).toBe(unsure);
        expect([Date.now() - from < 8_000, logins()], how).toEqual([true, before]);
      }
    }, 30_000);

    it("stops at the question about the server too, and a late yes saves nothing", async () => {
      const { m, s, signedIn } = await world();
      const closed = new AbortController();
      let say = (_: boolean) => {};
      let given: AbortSignal | undefined;
      const ask: Ui["ask"] = (_, about, signal) => {
        given = signal;
        setTimeout(() => closed.abort(), 20);
        return new Promise((done) => { say = done; });
      };
      expect(await signedIn({ server: "http://192.168.0.10:3000", show: () => {}, signal: closed.signal }, ask)).toBe("stopped");
      expect(given?.aborted).toBe(true);
      say(true);
      await new Promise((done) => setTimeout(done, 50));
      expect([new Settings(m.env).logins().confirmed, s.seen]).toEqual([[], []]);
      // A yes together with the stop
      const both = new AbortController();
      expect(await signedIn({ server: "http://192.168.0.10:3000", signal: both.signal }, async () => { both.abort(); return true; })).toBe("stopped");
      // Stopped by the question itself, which then never answers
      const own = new AbortController();
      expect(await signedIn({ server: "http://192.168.0.10:3000", signal: own.signal }, () => { own.abort(); return new Promise(() => {}); })).toBe("stopped");
      expect(new Settings(m.env).logins().confirmed).toEqual([]);
    });

    // Windows gives a test no way to send Ctrl-C to one program
    it.skipIf(process.platform === "win32")("ends a token that is on its way when a person types Ctrl-C, and at once when they do it twice", async () => {
      for (const twice of [false, true]) {
        const { s, m, logins, before } = await world();
        let polled = () => {};
        const isPolled = new Promise<void>((done) => { polled = done; });
        s.before = async (request) => {
          if (!isPoll(request)) return false;
          polled();
          await new Promise((done) => setTimeout(done, twice ? 2_500 : 300));
          // The program has ended by then
          return twice;
        };
        const child = m.start(m.home, ["login", "--no-browser"]);
        let err = "";
        child.stderr.on("data", (d) => (err += d));
        const closed = new Promise((done) => child.on("close", (code, signal) => done([code, signal])));
        await isPolled;
        child.kill("SIGINT");
        if (twice) {
          await new Promise((done) => setTimeout(done, 100));
          const from = Date.now();
          child.kill("SIGINT");
          expect(await closed).toEqual([130, null]);
          expect(Date.now() - from).toBeLessThan(2_000);
        } else {
          expect(await closed).toEqual([2, null]);
          expect(err).toContain("Stopped. Nothing was changed on this machine.\n");
          expect(ended(s)).toEqual([`Bearer ${OTHER}`]);
        }
        expect(logins()).toEqual(before);
      }
    }, 30_000);

    it("saves nothing when the stop comes together with the answer", async () => {
      const { s, signedIn, logins, before } = await world();
      const closed = new AbortController();
      const ask = Connection.prototype.ask;
      const spy = vi.spyOn(Connection.prototype, "ask").mockImplementation(async function (this: Connection, path, options) {
        const answer = await ask.call(this, path, options);
        if (path.endsWith("/abc123/token")) closed.abort();
        return answer;
      });
      open.push(() => spy.mockRestore());
      expect(await signedIn({ show: () => {}, signal: closed.signal })).toBe("stopped");
      await expect.poll(() => ended(s)).toEqual([`Bearer ${OTHER}`]);
      expect(logins()).toEqual(before);
    });
  });
});

describe("downloads", () => {
  it("writes nothing when the files are not the ones that the server lists", async () => {
    const s = await server(library([text("AGENTS.md", "listed")], {}, writeZip([text("AGENTS.md", "another")])));
    const { m, folder } = machine(s.url);
    expect(await m.run(folder, ["pull", ID, "--json"])).toMatchObject({ status: 2, json: { error: { code: "download_refused" } } });
    expect(tree(folder)).toEqual({});
  });
  it("uses no list of files that cannot lie on every disk", async () => {
    const good = [text("SKILL.md", "---\nname: tidy\ndescription: d\n---\n"), text("a", "x")];
    const about = { kind: "skill", name: "tidy" };
    let listed = good;
    const s = await server((request) => library(listed, about, writeZip(good))(request));
    const { m, folder } = machine(s.url);
    expect(await m.run(folder, ["pull", ID])).toMatchObject({ status: 0 });
    const before = tree(folder);
    const api = new Api(new Connection(s.url, TOKEN, "test"));
    for (const more of [["a"], ["A"], ["a/b"], ["A/b"], ["stra\u00dfe", "STRASSE"], ["../a"], ["nul"]]) {
      listed = [...good, ...more.map((path) => text(path, "y"))];
      s.seen.length = 0;
      for (const args of [["pull"], ["pull", ID, "--to", ".claude/skills/tidy"], ["diff"], ["diff", ID]]) {
        expect(await m.run(folder, [...args, "--json"]), `${args} ${more}`).toMatchObject({ status: 2, json: { ok: false, error: { code: "answer_refused" } } });
      }
      await expect(api.item(ID), more.join()).rejects.toMatchObject({ code: "answer_refused" });
      await expect(api.version(ID), more.join()).rejects.toMatchObject({ code: "answer_refused" });
      expect(s.seen.filter((r) => r.path.endsWith("/archive"))).toEqual([]);
      expect(tree(folder)).toEqual(before);
    }
    // It starts 29 processes, and a machine of the CI can be slow
  }, 30_000);
  it("takes no files of git, also when list and archive agree", async () => {
    for (const path of [".git/config", "a/.GIT/hooks/x"]) {
      const s = await server(library([text("SKILL.md", "---\nname: tidy\ndescription: d\n---\n"), text(path, "y")], { kind: "skill", name: "tidy" }));
      const { m, folder } = machine(s.url);
      expect(await m.run(folder, ["pull", ID, "--json"]), path).toMatchObject({ status: 2, json: { error: { code: "junk_files" } } });
      expect(tree(folder)).toEqual({});
    }
  });
  it("uses no archive that broke off", async () => {
    const s = await server(library([text("AGENTS.md", "x".repeat(5000))]));
    const { m, folder } = machine(s.url);
    const zip = writeZip([text("AGENTS.md", "x".repeat(5000))]);
    for (const announced of [true, false]) {
      s.before = (request, response) => {
        if (!request.url!.endsWith("/archive")) return false;
        response.writeHead(200, { "content-type": "application/zip", "x-item-version": "1", ...(announced && { "content-length": zip.length }) });
        response.write(zip.subarray(0, zip.length - 30), () => response.destroy());
        return true;
      };
      expect(await m.run(folder, ["pull", ID, "--json"])).toMatchObject({ status: 2, json: { error: { code: "network" } } });
      expect(tree(folder)).toEqual({});
    }
    // One that ends as if it were whole
    const short = await server(library([text("AGENTS.md", "x".repeat(5000))], {}, zip.subarray(0, zip.length - 30)));
    const other = machine(short.url);
    expect(await other.m.run(other.folder, ["pull", ID, "--json"])).toMatchObject({ status: 2, json: { error: { code: "archive_refused" } } });
    expect(tree(other.folder)).toEqual({});
  });
  it("writes only to places that agents read", async () => {
    for (const repositoryPath of [".git", ".github/workflows", "..", "/etc"]) {
      const s = await server(library([text("AGENTS.md", "x")], { repositoryPath }));
      const { m, folder } = machine(s.url);
      expect(await m.run(folder, ["pull", ID]), repositoryPath).toMatchObject({ status: 2 });
      expect(tree(m.base)).toEqual({});
    }
  });
  it("stops reading an answer that does not end", async () => {
    const { m, folder } = machine((await server(library([text("AGENTS.md", "x")], { more: "x".repeat(9_000_000) }))).url);
    expect(await m.run(folder, ["pull", ID, "--json"])).toMatchObject({ status: 2, json: { error: { code: "answer_refused" } } });
  });

  it("puts nothing but an id into an address", async () => {
    const s = await server(library([]));
    const api = new Api(new Connection(s.url, TOKEN, "test"));
    for (const id of ["../me/export", "a/b", "a?b", "", "a b"]) {
      for (const ask of [() => api.item(id), () => api.version(id), () => api.collection(id), () => api.items({ collection: id })]) await expect((async () => ask())()).rejects.toMatchObject({ code: "bad_id" });
    }
    expect(s.seen).toEqual([]);
  });

  it("shows a name from the server without its control characters", async () => {
    const s = await server(library([text("AGENTS.md", "x")], { name: "a\u001b[2Jb\n::error::c" }));
    const { m, folder } = machine(s.url);
    const got = await m.run(folder, ["pull", ID], { CI: "true" });
    expect(got).toMatchObject({ status: 0 });
    expect(got.out).toContain("a\\u{1b}[2Jb\\u{a}: :error: :c");
  });
});

describe("a network that fails", () => {
  it("waits when the server asks for it, and gives up when that takes too long", async () => {
    const s = await server(library([text("AGENTS.md", "x")]));
    let first = true;
    s.before = (_, response) => {
      if (!first) return false;
      first = false;
      response.writeHead(429, { "retry-after": "1", "content-type": "application/json" }).end('{"error":"rate_limited","message":"Slow down.","details":{"retryAfterSeconds":1}}');
      return true;
    };
    const { m, folder } = machine(s.url);
    const got = await m.run(folder, ["pull", ID]);
    expect(got, got.err).toMatchObject({ status: 0 });
    expect(got.err).toContain("asks to wait 1 second.");
    s.before = (_, response) => { response.writeHead(429, { "retry-after": "3600" }).end(); return true; };
    expect(await m.run(folder, ["pull", "--json"])).toMatchObject({ status: 2, json: { error: { code: "rate_limited", details: { retryAfterSeconds: 3600 } } } });
  });

  it("says once what it waits for when the answers take long", async () => {
    const s = await server(library([text("AGENTS.md", "x")]));
    s.before = async () => { await new Promise((done) => setTimeout(done, 3000)); return false; };
    const { m, folder } = machine(s.url);
    const got = await m.run(folder, ["pull", ID, "--to", "AGENTS.md", "--json"]);
    expect(got, got.err).toMatchObject({ status: 0, json: { ok: true } });
    expect(got.err.split(`Still waiting for ${s.url}.`)).toHaveLength(2);
    s.before = null;
    expect((await m.run(folder, ["pull"])).err).not.toContain("Still waiting");
  }, 30_000);

  it("names every problem that the server found, and what to do about a request that is too large", async () => {
    const answers: [number, object, string[]][] = [
      [422, { error: "invalid_request", message: "Something in the request is wrong: a field.", details: { fields: [{ field: "meta.name", reason: "limit", limit: "nameCharacters" }, { field: "archive", reason: "missing" }, { field: "meta.x\u001b[2J", reason: "unknown" }, { field: "baseUpdatedAt", reason: "value" }] } },
        ["meta.name is over the limit nameCharacters", "archive is missing", "meta.x\\u{1b}[2J is not a known field", "baseUpdatedAt has a value that is not valid"]],
      [422, { error: "invalid_request", message: "Something in the request is wrong: a field.", details: { fields: [{ field: "body", reason: "value" }] } }, ["did not arrive whole or in time, so try again"]],
      [422, { error: "invalid_request", message: "Something in the request is wrong: a field.", details: { fields: [{ field: "body", reason: "unknown" }] } }, ["takes no body"]],
      [422, { error: "path_refused", message: "Some file paths are not allowed.", details: { paths: [{ path: "a:b", rule: "path_reserved_character" }, { path: "nul", rule: "path_reserved_name" }] } }, ["a:b holds a character that Windows reserves", "nul holds a name that Windows reserves"]],
      [422, { error: "junk_files", message: "The zip holds files of the operating system or of git.", details: { paths: [".DS_Store", "a/.git/x"] } }, [".DS_Store; a/.git/x"]],
      [422, { error: "edit_refused", message: "The list of deleted files does not fit.", details: { rule: "delete_unknown", paths: ["gone.md"] } }, ["does not fit. gone.md."]],
      [413, { error: "request_too_large", message: "Too large.", details: { limit: "requestBytes", max: 6_000_000 } }, ["Leave some out, or make two items of them"]],
      [413, { error: "request_too_large", message: "Too large.", details: { limit: "jsonRequestBytes", max: 500_000 } }, ["Make the texts of the request shorter"]],
      // An answer that does not have the shape of the contract
      [422, { error: "invalid_request", message: "Odd.", details: { fields: [null, 3, { field: {} }, { path: [] }] } }, ["Odd."]],
      [422, { error: "path_refused", message: "Odd.", details: { paths: "x" } }, ["Odd."]],
    ];
    for (const [status, body, expected] of answers) {
      const s = await server(async () => Response.json(body, { status }));
      const { m, folder } = machine(s.url);
      const got = await m.run(folder, ["pull", ID, "--json"]);
      expect(got).toMatchObject({ status: 2, json: { error: { code: (body as { error: string }).error } } });
      for (const part of expected) expect(got.err).toContain(part);
      expect(s.seen.length).toBe(1);
    }
  });

  it("says once what the message of the server names already", async () => {
    const field = { field: "meta.name", reason: "missing" };
    for (const { code, details } of [
      invalid(field as Field), new ApiError("path_refused", { paths: [{ path: "nul", rule: "path_reserved_name" }] }),
      new ApiError("junk_files", { paths: [".DS_Store"] }), new ApiError("edit_refused", { rule: "delete_unknown", paths: ["gone.md"] }),
    ]) {
      const answer = errorResponse(new ApiError(code, details));
      const { message } = await answer.clone().json();
      const s = await server(async () => answer.clone());
      const { m, folder } = machine(s.url);
      const got = await m.run(folder, ["pull", ID, "--json"]);
      expect(got).toMatchObject({ status: 2, json: { error: { code } } });
      expect(got.json.error.message).toBe(`${s.url}: ${message}`);
    }
  });

  it("says that nobody answers, and that a server is not of version 5", async () => {
    const s = await server(async () => new Response("<html>", { status: 404 }));
    const { m, folder } = machine(s.url);
    expect((await m.run(folder, ["pull", ID])).err).toContain("did not answer like LynxPrompt 5 (404)");
    await s.close();
    const got = await m.run(folder, ["pull", ID, "--json"]);
    expect(got).toMatchObject({ status: 2, json: { error: { code: "network" } } });
    expect(got.err).toContain("refused the connection");
  });

  it("does not blame the version when something on the way answers", async () => {
    let answer = () => new Response();
    const s = await server(async () => answer());
    const { m, folder } = machine(s.url);
    const plain = (type: string, status: number) => () => new Response("Internal Server Error", { status, headers: { "content-type": type } });
    for (const [got, code, part] of [[plain("text/plain", 500), "not_lynxprompt", "failed (500)"], [plain("text/html; charset=utf-8", 200), "answer_refused", "A web page came back"]] as const) {
      answer = got;
      const ran = await m.run(folder, ["pull", ID, "--json"]);
      expect(ran).toMatchObject({ status: 2, json: { error: { code } } });
      expect(ran.err).toContain(part);
      expect(ran.err).toContain("something else on the way may have answered");
      expect(ran.err).not.toMatch(/version|up to date/);
    }
  });

  it("calls a server unavailable when only the proxy in front of it answers", async () => {
    let answer = new Response();
    const s = await server(async () => answer);
    const connection = new Connection(s.url, TOKEN, "test");
    open.push(() => connection.close());
    const codeOf = (got: Response) => { answer = got; return connection.ask("/api/v2/token").then(() => "answered", (error: Problem) => error.code); };
    const page = (status: number) => new Response("<html>", { status, headers: { "content-type": "text/html" } });
    // Cloudflare answers with 520 to 530 when the server behind it is down
    for (const status of [502, 503, 504, 520, 522, 526, 530]) expect(await codeOf(page(status)), String(status)).toBe("unavailable");
    for (const status of [500, 505, 519, 531]) expect(await codeOf(page(status)), String(status)).toBe("not_lynxprompt");
    // The error of a LynxPrompt server counts, whatever the status
    expect(await codeOf(Response.json({ error: "internal", message: "It failed." }, { status: 522 }))).toBe("internal");
  });

  it("does not say that a new item may be saved when no byte of it was sent", async () => {
    const s = await server(async () => new Response("<html>", { status: 504 }));
    const create = () => new Api(new Connection(s.url, TOKEN, "test")).create({ collectionId: "c1", kind: "instructions" }, [text("AGENTS.md", "x")]).then(() => null, (error: Problem) => error);
    expect(await create()).toMatchObject({ code: "unavailable", line: expect.stringContaining("(504). Nobody knows"), details: { unknown: true } });
    await s.close();
    const refused = await create();
    expect(refused).toMatchObject({ code: "network", details: { sent: false } });
    expect(refused!.line).not.toContain("Nobody knows");
  });

  it("says that nobody knows when something on the way answers a write in place of the server", async () => {
    const page = (status: number, type: string) => new Response("<html>", { status, headers: { "content-type": type } });
    const files = [text("AGENTS.md", "x")];
    const doubt: [string, () => Response, string][] = [
      ["a page with 200", () => page(200, "text/html"), "answer_refused"], ["a plain 500", () => page(500, "text/plain"), "not_lynxprompt"],
      ["504", () => page(504, "text/html"), "unavailable"], ["an answer that nobody can read", () => Response.json({ id: 1 }), "answer_refused"],
    ];
    const none: [string, () => Response, string][] = [
      ["a refusal", () => Response.json({ error: "internal", message: "It failed." }, { status: 500 }), "internal"], ["not ready", () => Response.json({ error: "unavailable", message: "Not ready." }, { status: 503 }), "unavailable"],
      ["a page with 403", () => page(403, "text/html"), "not_lynxprompt"],
    ];
    for (const [list, unknown] of [[doubt, true], [none, undefined]] as const) for (const [name, answer, code] of list) {
      const s = await server(async (request) => (request.method === "POST" ? answer() : library(files)(request)));
      const connection = new Connection(s.url, TOKEN, "test");
      open.push(() => connection.close());
      const api = new Api(connection);
      const posts = () => s.seen.filter((r) => r.method === "POST").length;
      const failed = async (work: Promise<unknown>) => work.then(() => null, (error: Problem) => error);
      const made = await failed(api.create({ collectionId: "c1", kind: "instructions" }, files));
      expect([made?.code, made?.details.unknown, made?.line.includes("Nobody knows")], name).toEqual([code, unknown, unknown === true]);
      // Two items may have the same name, so this one goes out once
      expect(posts(), name).toBe(1);

      const edit = [text("AGENTS.md", "y")];
      const base = { baseVersion: 1, baseCollectionId: "c1" };
      const saved = await failed(api.save(ID, base, { files: edit, deleted: [] }, manifestOf(edit).files));
      expect([saved?.details.unknown, saved?.line.includes("nobody knows")], name).toEqual([unknown, unknown === true]);
      expect(posts(), name).toBe(unknown ? 4 : 2);
      // The server has the files, so the version is saved
      if (unknown) expect(await api.save(ID, base, { files, deleted: [] }, manifestOf(files).files), name).toMatchObject({ item: { version: 1 }, created: true });
    }
  });

  it("does not end well when the one item that was named goes away meanwhile", async () => {
    const files = [text("AGENTS.md", "x")];
    for (const more of [{ LYNXPROMPT_TOKEN: TOKEN }, {}] as Record<string, string>[]) {
      const s = await server(library(files));
      const { m, folder } = machine(s.url, more);
      const first = await m.run(folder, ["pull", ID, "--to", "AGENTS.md"]);
      expect(first, first.err).toMatchObject({ status: 0 });
      let reads = 0;
      s.before = (request, response) => request.url === `/api/v2/items/${ID}` && ++reads > 1 && Boolean(response.writeHead(404, { "content-type": "application/json" }).end('{"error":"not_found","message":"Not found."}'));
      const got = await m.run(folder, ["pull", "AGENTS.md", "--json"]);
      expect(got).toMatchObject({ status: 2, json: { ok: false, error: { code: "not_found" } } });
      expect(got.err).toContain("does not show AGENTS.md");
      expect(reads).toBe(2);
    }
  });

  it("works without a home folder when the environment has all it needs", async () => {
    const s = await server(library([text("AGENTS.md", "x")]));
    const { m, folder } = machine(s.url);
    const got = await m.run(folder, ["pull", ID], { HOME: "", USERPROFILE: "", APPDATA: "" });
    if (process.platform === "win32" && got.status === 0) return;
    expect(got, got.err).toMatchObject({ status: 0 });
    expect(got.err).toContain("Your answers are not remembered");
  });

  it("goes through the proxy of the environment, but never to this computer", async () => {
    const s = await server(library([text("AGENTS.md", "x")]));
    const through: string[] = [];
    const proxy = createServer((request, response) => {
      through.push(request.url!);
      const to = new URL(request.url!);
      ask(`${s.url}${to.pathname}`, { method: request.method, headers: request.headers }, (got) => { response.writeHead(got.statusCode!, got.headers); got.pipe(response); }).end();
    });
    await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
    open.push(() => { proxy.closeAllConnections(); proxy.close(); });
    const { m, folder } = machine("http://lynxprompt-server");
    put(m.home, { [settingsOf(m)]: JSON.stringify({ format: 1, server: null, confirmed: ["http://lynxprompt-server"], logins: {} }) });
    const env = { HTTP_PROXY: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}` };
    const got = await m.run(folder, ["pull", ID], env);
    expect(got, got.err).toMatchObject({ status: 0 });
    expect(through[0]).toBe(`http://lynxprompt-server/api/v2/items/${ID}`);
    through.length = 0;
    const near = machine(s.url);
    expect(await near.m.run(near.folder, ["pull", ID], env)).toMatchObject({ status: 0 });
    expect(through).toEqual([]);
  });
});

describe("the command line", () => {
  it("answers an old command name with one line that says what to use now", async () => {
    const { m, folder } = machine("http://localhost:9");
    for (const name of ["wizard", "analyze", "convert", "merge", "import", "search", "list", "hierarchies", "link", "unlink", "sync", "whoami", "config"]) {
      const got = await m.run(folder, [name, "whatever", "--old-flag"]);
      expect(got, name).toMatchObject({ status: 2, out: "" });
      expect(got.err.trim().split("\n"), name).toHaveLength(1);
      expect(got.err, name).not.toContain("is not a command");
    }
  }, 60_000);

  it("answers `help` for a name that is no command as it answers that name", async () => {
    const { m, folder } = machine("http://localhost:9");
    for (const name of ["list", "foo"]) {
      const got = await m.run(folder, ["help", name]);
      expect([got.status, got.out, got.err], name).toEqual([2, "", (await m.run(folder, [name])).err]);
    }
    expect((await m.run(folder, ["help", "push"])).out).toContain("Usage: lynxp push");
    expect((await m.run(folder, ["help", "help"])).out).toContain("Usage: lynxp <command>");
  });

  it("does not call files equal that nothing links", async () => {
    const s = await server(library([text("AGENTS.md", "x")]));
    const { m, folder } = machine(s.url);
    put(folder, { "AGENTS.md": "x" });
    const none = await m.run(folder, ["diff"]);
    expect([none.status, none.out]).toEqual([0, expect.stringContaining("Nothing is linked here. Get an item with")]);
    // A file of version 4 without an entry links nothing either
    put(folder, { ".lynxprompt/blueprints.yml": 'version: "1"\nblueprints: []\n' });
    expect(await m.run(folder, ["diff"])).toMatchObject({ status: 0, out: none.out });
    expect(await m.run(folder, ["pull", ID, "--to", "AGENTS.md"])).toMatchObject({ status: 0 });
    expect(await m.run(folder, ["diff"])).toMatchObject({ status: 0, out: "No differences.\n" });
  });

  it("fails when its output cannot be written, but not when the reader has seen enough", async () => {
    const { m, folder } = machine("http://localhost:9", {});
    const into = (stdout: number | "pipe", args: string[]) => {
      const child = spawn(process.execPath, [CLI, ...args], { cwd: folder, env: m.env as unknown as NodeJS.ProcessEnv, stdio: ["ignore", stdout, "pipe"] });
      let err = "";
      child.stderr!.on("data", (d) => (err += d));
      child.stdout?.destroy();
      return new Promise((done) => child.on("close", (status) => done([status, err])));
    };
    // A file that is open for reading only refuses every byte, as a full disk does
    put(folder, { full: "" });
    const full = fs.openSync(join(folder, "full"), "r");
    for (const args of [["--version"], ["help"], ["status", "--json"]]) expect(await into(full, args), args[0]).toEqual([2, expect.stringMatching(/^The output cannot be written \(\w+\), so it is not complete\.\n$/)]);
    fs.closeSync(full);
    expect(await into("pipe", ["help"])).toEqual([0, ""]);
  });

  it("keeps JSON on stdout, also for a mistake in the command", async () => {
    const { m, folder } = machine("http://localhost:9");
    expect(await m.run(folder, ["pull", "--nope", "--json"])).toMatchObject({ status: 2, json: { ok: false, error: { code: "usage" } } });
    expect(await m.run(folder, ["--help"])).toMatchObject({ status: 0, err: "" });
    for (const args of [["check", "--help", "--json"], ["--help", "--json"], ["--json", "help", "check"]]) {
      expect(await m.run(folder, args), args.join(" ")).toMatchObject({ status: 0, err: "", json: { ok: true, help: expect.stringContaining("Usage: lynxp") } });
    }
    expect(await m.run(folder, ["--version", "--json"])).toMatchObject({ status: 0, json: { ok: true, version: expect.stringMatching(/^\d+\.\d+\.\d+/) } });
  });

  it("does not call files missing that it could not read", async () => {
    const s = await server(library([text("SKILL.md", "---\nname: tidy\ndescription: d\n---\n"), text("bin", "x")], { kind: "skill", name: "tidy" }));
    const { m, folder } = machine(s.url);
    expect(await m.run(folder, ["pull", ID])).toMatchObject({ status: 0 });
    put(folder, { ".agents/skills/tidy/large": Buffer.alloc(5_000_001) });
    const got = await m.run(folder, ["check", "--json"]);
    expect(got.status).toBe(1);
    expect(got.json.places[0].problems).toEqual([expect.stringContaining("is larger than 5000000 bytes")]);
  });

  it("tells an edited file from a broken one", async () => {
    const s = await server(library([text("SKILL.md", "---\nname: tidy\ndescription: d\n---\n"), text("bin", "x")], { kind: "skill", name: "tidy" }));
    const { m, folder } = machine(s.url);
    const place = ".agents/skills/tidy";
    expect(await m.run(folder, ["pull", ID])).toMatchObject({ status: 0 });
    expect((await m.run(folder, ["check", "--json"])).json).toMatchObject({ clean: true, places: [{ target: place, problems: [], changes: null }] });

    put(folder, { [`${place}/bin`]: "y", [`${place}/new.md`]: "z" });
    const note = `Differs from the linked version: bin (changed), new.md (new). Push it, or take the server's files with \`lynxp pull ${ID} --to ${place} --replace\`.`;
    expect(await m.run(folder, ["check"])).toMatchObject({ status: 1, out: `! ${place} (skill)\n    ${note}\n1 place checked, 1 with problems or changes.\n` });
    const edited = await m.run(folder, ["check", "--json"]);
    expect(edited).toMatchObject({ status: 1, json: { clean: false } });
    expect(edited.json.places).toEqual([{ target: place, kind: "skill", problems: [], changes: { files: [{ path: "bin", state: "changed" }, { path: "new.md", state: "new" }], note }, notes: [] }]);

    put(folder, { [`${place}/SKILL.md`]: "Steps.\n" });
    const broken = await m.run(folder, ["check", "--json"]);
    expect(broken).toMatchObject({ status: 1, json: { places: [{ problems: [expect.stringContaining("SKILL.md")], changes: { files: [{ path: "SKILL.md" }, { path: "bin" }, { path: "new.md" }] } }] } });
  });

  it("fails a check over hidden characters, and one that found nothing to check", async () => {
    const { m, folder } = machine("http://localhost:9");
    const none = await m.run(folder, ["check", "--json"]);
    expect(none).toMatchObject({ status: 1, json: { ok: false, error: { code: "nothing" } } });
    expect(await m.run(folder, ["check"])).toMatchObject({ status: 1, out: "", err: expect.stringContaining("nothing was checked") });
    fs.mkdirSync(join(folder, "empty"));
    expect((await m.run(folder, ["check", "empty", "--json"]))).toMatchObject({ status: 1, json: { clean: false, places: [{ problems: ["There is no file in empty."] }] } });

    // A byte order mark in front hides nothing. A script and a line for the shell are facts for a review
    put(folder, { "AGENTS.md": "\ufeffRun `x`\n", ".agents/skills/tidy/SKILL.md": "---\nname: tidy\ndescription: d\n---\n", ".agents/skills/tidy/run.sh": "#!/bin/sh\n" });
    const clean = await m.run(folder, ["check", "--json"]);
    expect(clean).toMatchObject({ status: 0, json: { clean: true } });
    expect(JSON.stringify(clean.json.places)).toContain("a script");
    put(folder, { "AGENTS.md": "One\nTw\u200bo\nThree\u202e\n", ".agents/skills/tidy/run.sh": "#!/bin/sh\n# \u{e0041}\n" });
    const hidden = await m.run(folder, ["check", "--json"]);
    expect(hidden).toMatchObject({ status: 1, json: { ok: true, clean: false } });
    const [skill, instructions] = [...hidden.json.places].sort((a, b) => (a.kind < b.kind ? 1 : -1));
    expect([instructions.problems, instructions.notes]).toEqual([[expect.stringMatching(/^AGENTS\.md has hidden characters \(line 2, 3\)\./)], []]);
    expect(skill.problems).toEqual([expect.stringMatching(/^\.agents\/skills\/tidy\/run\.sh has hidden characters \(line 2\)\./)]);
    expect(skill.notes.join()).toMatch(/a script/);
    expect(skill.notes.join()).not.toContain("hidden");
  });

  it("checks what agents read below the root of a project", async () => {
    const { m, folder } = machine("http://localhost:9");
    const skill = "---\nname: good\ndescription: d\n---\n";
    put(folder, {
      "packages/api/.claude/skills/good/SKILL.md": skill, "packages/api/.claude/rules/web/style.md": "x", "packages/api/.windsurfrules": "x", ".github/AGENTS.md": "x", "packages/api/AGENTS.md": "x",
      // No agent reads these, or the folder belongs to no agent
      "packages/api/.gemini/skills/good/SKILL.md": skill, "packages/node_modules/a/.claude/skills/good/SKILL.md": skill, ".cache/copy/AGENTS.md": "x", ".claude/worktrees/one/AGENTS.md": "x",
    });
    const got = await m.run(folder, ["check", "--json"]);
    expect(got).toMatchObject({ status: 0, json: { clean: true } });
    expect(got.json.places.map((p: { target: string }) => p.target).sort()).toEqual([".github/AGENTS.md", "packages/api/.claude/rules/web/style.md", "packages/api/.claude/skills/good", "packages/api/.windsurfrules", "packages/api/AGENTS.md"]);
    expect(await m.run(folder, ["check", ".cache/copy/AGENTS.md", "--json"])).toMatchObject({ status: 0, json: { places: [{ target: ".cache/copy/AGENTS.md" }] } });
  });

  it("names the fault in a file that it cannot read, and repeats nothing from it", async () => {
    const { m, folder } = machine("http://localhost:9");
    const place = ".claude/skills/tidy";
    const problems = async (files: Record<string, string>) => {
      put(folder, files);
      const { places } = (await m.run(folder, ["check", "--json"])).json;
      return places.flatMap((p: { problems: string[] }) => p.problems);
    };
    expect(await problems({ [`${place}/SKILL.md`]: "---\nname: tidy\ndescription: d\n\nSteps.\n" })).toEqual([`${place}: the frontmatter of SKILL.md has no end. Put a line with only --- after its last field.`]);
    expect(await problems({ [`${place}/SKILL.md`]: "---\nname: tidy\ndescription: Use: always\n---\n" })).toEqual([expect.stringContaining("A text with a colon in it needs quotes")]);
    // It can be read, and the two fields are what is missing
    for (const head of ["name: tidy\n", "", "# nothing yet\n"]) expect(await problems({ [`${place}/SKILL.md`]: `---\n${head}---\n` }), head).toEqual([expect.stringContaining("SKILL.md needs frontmatter with a name")]);
    const good = { [`${place}/SKILL.md`]: "---\nname: tidy\ndescription: d\n---\n" };
    expect(await problems({ [`${place}/SKILL.md`]: `\ufeff${good[`${place}/SKILL.md`]}` })).toEqual([`${place}: SKILL.md starts with a byte order mark (BOM), which nobody sees. Save it as UTF-8 without BOM.`]);
    fs.writeFileSync(join(folder, place, "SKILL.md"), Buffer.from("\ufeff---\nname: tidy\n", "utf16le"));
    expect(await problems({})).toEqual([`${place}: SKILL.md is saved as UTF-16. Save it as UTF-8.`]);
    const broken = await problems({ ...good, ".mcp.json": '{\n  "mcpServers": {}, // my own\n}\n' });
    expect(broken).toEqual([".mcp.json: the file is not valid JSON, near line 2. JSON takes no comments, and no comma after the last entry."]);
    expect(await problems({ ".mcp.json": '{"mcpServers":{"a":{"env":{"KEY": hunter2}}}}' })).toEqual([expect.not.stringContaining("hunter2")]);
    expect(await problems({ ".mcp.json": '{"mcpServers":{},"x":1}' })).toEqual([".mcp.json: the file has to be JSON with mcpServers as its only key."]);
    expect(await problems({ ".mcp.json": '{"mcpServers":{}}' })).toEqual([]);
  });

  it("names every place that it counts", async () => {
    const s = await server(library([text("AGENTS.md", "x")]));
    const { m, folder } = machine(s.url);
    expect(await m.run(folder, ["pull", ID, "--to", "AGENTS.md"])).toMatchObject({ status: 0 });
    expect(await m.run(folder, ["check"])).toMatchObject({ status: 0, out: "= AGENTS.md (instructions)\n1 place checked, 0 with problems or changes.\n" });
  });

  it("checks files without the network", async () => {
    const { m, folder } = machine("http://localhost:9");
    put(folder, { "AGENTS.md": "x", "node_modules/a/AGENTS.md": "x", ".agents/skills/good/SKILL.md": "---\nname: good\ndescription: d\n---\n", ".agents/skills/good/run.sh": "x" });
    expect(await m.run(folder, ["check", "--json"])).toMatchObject({ status: 0, json: { clean: true, places: [{ target: ".agents/skills/good" }, { target: "AGENTS.md" }] } });
    put(folder, { ".claude/skills/other/SKILL.md": "---\nname: good\ndescription: d\n---\n", ".mcp.json": "{" });
    const got = await m.run(folder, ["check"]);
    expect(got).toMatchObject({ status: 1 });
    expect(got.out).toContain("Give the folder the name from SKILL.md.");
    expect(got.out).toContain("not valid JSON");
    expect(await m.run(folder, ["check", "AGENTS.md"])).toMatchObject({ status: 0 });
    fs.symlinkSync(join(folder, ".agents"), join(folder, ".cursor"), "junction");
    expect((await m.run(folder, ["check", ".cursor/skills/good"])).err + (await m.run(folder, ["check", ".cursor/skills/good"])).out).toContain("is a link");
  });
});
