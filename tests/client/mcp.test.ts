// @vitest-environment node
import { spawn } from "node:child_process";
import { join } from "node:path";
import { Client as ModernClient } from "@modelcontextprotocol/client";
import { StdioClientTransport as ModernStdio } from "@modelcontextprotocol/client/stdio";
import { Client as OlderClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport as OlderStdio } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Runtime } from "@/server/runtime";
import { LIMITS, writeZip } from "../../packages/core/src";
import { base, dropDatabases } from "../server/databases";
import { call, collection, endWorld, file, item, person, publicNow, skill, token, world, type Person } from "../server/world";
import { CLI, Machine, put, serve, tree, type Served } from "./serve";

// `lynxp mcp` with the official clients, of the newest revision and of the ones before.

type Tools = { listTools(): Promise<{ tools: { name: string }[] }>; callTool(ask: { name: string; arguments: Record<string, unknown> }): Promise<any>; close(): Promise<void> };

describe.skipIf(!base)("lynxp mcp", () => {
  let rt: Runtime, server: Served, me: Person, m: Machine, id: string, open: string;
  const signedIn: Record<string, string> = {};
  const params = (args: string[], env: Record<string, string>) => ({ command: process.execPath, args: [CLI, "mcp", ...args], env: { ...m.env, ...env }, cwd: m.home });
  const ways: Record<string, (args: string[], env?: Record<string, string>) => Promise<Tools>> = {
    "2026-07-28": async (args, env = signedIn) => {
      const client = new ModernClient({ name: "test", version: "1" }, { versionNegotiation: { mode: "auto" } } as never);
      await client.connect(new ModernStdio(params(args, env)));
      expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
      return client as unknown as Tools;
    },
    "2025-11-25": async (args, env = signedIn) => {
      const client = new OlderClient({ name: "test", version: "1" });
      await client.connect(new OlderStdio(params(args, env)));
      expect(client.getServerVersion()?.name).toBe("lynxprompt");
      return client as unknown as Tools;
    },
  };
  const read = (result: any) => ({ failed: result.isError === true, value: JSON.parse(result.content[0].text) });

  beforeAll(async () => {
    rt = await world("mcp");
    server = await serve();
    me = await person(rt, { canPublish: true });
    m = new Machine(server.url);
    signedIn.LYNXPROMPT_TOKEN = (await token(rt, me.id, "write")).bearer!;
    ({ id } = await item(me.session, me.personal, skill("tidy", file("logo.bin", Buffer.from([0, 255])), file("a.md", "a\u202eb\n"))));
    open = await collection(rt, me.id, { name: "Open" });
    await item(me.session, open, skill("everyone"));
    await publicNow(rt, open);
  }, 120_000);
  afterAll(async () => {
    m?.remove();
    await server?.close();
    await endWorld(rt);
    await dropDatabases();
  });

  describe.each(Object.keys(ways))("over %s", (version) => {
    const connect = ways[version];
    it("offers to read, and to save only with --write", async () => {
      const client = await connect([]);
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["search", "get_item"]);
      const refused = await client.callTool({ name: "save_item", arguments: { kind: "skill" } }).then((r) => r.isError === true, () => true);
      expect(refused).toBe(true);
      const found = read(await client.callTool({ name: "search", arguments: { query: "tidy", kind: "skill" } }));
      expect(found).toMatchObject({ failed: false, value: { where: "mine", items: [{ id, name: "tidy" }] } });
      const got = await client.callTool({ name: "get_item", arguments: { id } });
      expect(read(got).value).toMatchObject({ mine: true, version: 1, files: [{ path: "SKILL.md", text: expect.stringContaining("name: tidy") }, { path: "a.md", text: "a\u202eb\n" }, { path: "logo.bin", note: "Not text" }] });
      expect(got.content[0].text).toContain("a\\u202eb");
      expect(read(await client.callTool({ name: "get_item", arguments: { id: "../me/export" } }))).toMatchObject({ failed: true, value: { error: "usage" } });
      await client.close();
    }, 30_000);

    it("saves on top of the version that was read, and nothing public", async () => {
      const client = await connect(["--write"]);
      const made = read(await client.callTool({ name: "save_item", arguments: { kind: "instructions", files: [{ path: "AGENTS.md", text: "One\n" }] } })).value;
      expect(made).toMatchObject({ version: 1, created: true });
      const change = (more: object) => client.callTool({ name: "save_item", arguments: { id: made.id, files: [{ path: "AGENTS.md", text: "Two\n" }], ...more } }).then(read);
      expect(await change({})).toMatchObject({ failed: true, value: { error: "usage" } });
      expect(await change({ baseVersion: 1 })).toMatchObject({ failed: false, value: { version: 2 } });
      expect(await change({ baseVersion: 1, files: [{ path: "AGENTS.md", text: "Three\n" }] })).toMatchObject({ failed: true, value: { error: "version_conflict", details: { currentVersion: 2 } } });
      expect(await change({ baseVersion: 2, files: [{ path: "AGENTS.md", text: `ghp_${"a".repeat(36)}\n` }] })).toMatchObject({ failed: true, value: { error: "secret_like_text" } });
      const secret = `ghp_${"a".repeat(36)}`;
      expect(await change({ baseVersion: 2, note: `for ${secret}` })).toMatchObject({ failed: true, value: { error: "secret_like_text" } });
      const folder = (more: object, note?: string) => client.callTool({ name: "save_item", arguments: { kind: "skill", files: [{ path: "SKILL.md", text: "---\nname: b\ndescription: d\n---\n" }, more], ...(note && { note }) } }).then(read);
      expect(await folder({ path: "blob.txt", text: `\0${secret}` })).toMatchObject({ failed: true, value: { error: "usage" } });
      expect(await folder({ path: ".env", text: "A=1\n" })).toMatchObject({ failed: true, value: { error: "secret_like_text" } });
      expect(await folder({ path: `${secret}.md`, text: "x" })).toMatchObject({ failed: true, value: { error: "secret_like_text" } });
      expect(read(await client.callTool({ name: "save_item", arguments: { kind: "instructions", collectionId: open, files: [{ path: "AGENTS.md", text: "x" }] } }))).toMatchObject({ failed: true, value: { error: "not_found" } });
      expect((await call(me.session, "GET", `/items/${made.id}`)).body.version).toBe(2);
      await client.close();
    }, 30_000);

    it("says that nobody knows when the answer to a new item got lost", async () => {
      const client = await connect(["--write"]);
      server.after = (request) => request.method === "POST";
      const got = read(await client.callTool({ name: "save_item", arguments: { kind: "instructions", files: [{ path: "AGENTS.md", text: "One\n" }] } }));
      server.after = null;
      expect(got).toMatchObject({ failed: true, value: { error: "network", message: expect.stringContaining("Nobody knows whether the item was saved") } });
      await client.close();
    }, 30_000);

    it("takes the name and description of a skill or an agent from its file, as a push does", async () => {
      const client = await connect(["--write"]);
      const save = async (more: object) => read(await client.callTool({ name: "save_item", arguments: more as Record<string, unknown> })).value;
      const now = async (of: string) => (await call(me.session, "GET", `/items/${of}`)).body;
      const text = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\nText\n`;
      const files = (path: string, ...about: [string, string]) => ({ files: [{ path, text: text(...about) }] });
      const made = await save({ kind: "skill", ...files("SKILL.md", "sorts", "Sorts things.") });
      expect(await now(made.id)).toMatchObject({ name: "sorts", description: "Sorts things." });
      expect(await save({ id: made.id, baseVersion: 1, ...files("SKILL.md", "orders", "Orders things.") })).toMatchObject({ name: "orders", version: 2 });
      const second = await now(made.id);
      expect(second).toMatchObject({ name: "orders", description: "Orders things." });
      const found = read(await client.callTool({ name: "search", arguments: { query: "orders things" } })).value.items;
      expect(found.map((i: { id: string }) => i.id)).toEqual([made.id]);
      // One that was given on the page is left alone
      await call(me.session, "PATCH", `/items/${made.id}`, { json: { baseUpdatedAt: second.updatedAt, description: "My own" } });
      await save({ id: made.id, baseVersion: 2, ...files("SKILL.md", "orders", "Something else.") });
      expect(await now(made.id)).toMatchObject({ version: 3, name: "orders", description: "My own" });

      const agent = await save({ kind: "agent", ...files("reviewer.md", "reviewer", "Reviews.") });
      expect(await now(agent.id)).toMatchObject({ name: "reviewer.md", description: "Reviews." });
      const long = await save({ kind: "agent", ...files("long.md", "long", "é".repeat(LIMITS.descriptionCharacters + 1)) });
      expect((await now(long.id)).description).toBe("é".repeat(LIMITS.descriptionCharacters));
      const plain = await save({ kind: "instructions", ...files("AGENTS.md", "a", "Not one of the item.") });
      expect((await now(plain.id)).description).toBeNull();

      // YAML escapes: a character that the server refuses, and a secret that the file does not show
      for (const escape of ["\\0", "\\uD800"]) {
        const odd = await save({ kind: "agent", ...files("odd.md", "odd", `"a${escape}b"`) });
        expect(await now(odd.id)).toMatchObject({ version: 1, description: null });
      }
      const hidden = { kind: "agent", ...files("hidden.md", "hidden", `"\\x67hp_${"a".repeat(36)}"`) };
      expect(await save(hidden)).toMatchObject({ error: "secret_like_text", message: expect.stringContaining("description in hidden.md") });

      // The files are saved, and the answer says that the description may not be
      server.before = (request, response) => request.method === "PATCH" && Boolean(response.writeHead(503).end());
      const half = await save({ id: agent.id, baseVersion: 1, ...files("reviewer.md", "reviewer", "Reviews more.") });
      server.before = null;
      expect(half).toMatchObject({ version: 2, created: true, warning: expect.stringContaining("did not confirm the new name or description") });
      expect(await now(agent.id)).toMatchObject({ version: 2, description: "Reviews." });
      await client.close();
    }, 30_000);
  });

  it("gives the address of an item, which a terminal takes to the same server", async () => {
    const client = await ways["2026-07-28"]([]);
    const [found] = read(await client.callTool({ name: "search", arguments: { query: "tidy" } })).value.items;
    const { address } = read(await client.callTool({ name: "get_item", arguments: { id } })).value;
    await client.close();
    expect([address, found.address]).toEqual([`${server.url}/c/${me.personal}/${id}`, address]);
    // This terminal is set up for another server
    const elsewhere = new Machine("");
    try {
      const { LYNXPROMPT_CONFIG_DIR: _, ...env } = elsewhere.env;
      put(elsewhere.home, { "settings/logins.json": JSON.stringify({ format: 1, server: "http://localhost:9", confirmed: [], logins: { [server.url]: { token: signedIn.LYNXPROMPT_TOKEN } } }) });
      const folder = elsewhere.project("p");
      const more = { ...env, LYNXPROMPT_CONFIG_DIR: join(elsewhere.home, "settings") };
      expect(await elsewhere.run(folder, ["pull", id], more)).toMatchObject({ status: 2 });
      expect(await elsewhere.run(folder, ["pull", address], more)).toMatchObject({ status: 0 });
      expect(Object.keys(tree(folder))).toContain(".agents/skills/tidy/SKILL.md");
    } finally {
      elsewhere.remove();
    }
  }, 30_000);

  it("shows the secret of a token in the text of a file only", async () => {
    const secret = `lp_${"d".repeat(64)}`;
    const text = `---\nname: leaky\ndescription: use ${secret}\n---\n${secret}\n`;
    const { body: made } = await call(me.session, "POST", "/items", { meta: { collectionId: me.personal, kind: "skill", description: `use ${secret}` }, archive: writeZip([file("SKILL.md", text)]) });
    const client = await ways["2026-07-28"]([]);
    try {
      const search = await client.callTool({ name: "search", arguments: { query: "leaky" } });
      expect(read(search).value.items[0].description).toBe("use lp_…");
      const got = read(await client.callTool({ name: "get_item", arguments: { id: made.id } })).value;
      expect([got.description, got.files[0].text]).toEqual(["use lp_…", text]);
    } finally {
      await client.close();
    }
  }, 30_000);

  it("shows public items without a login, and does not start to write without one", async () => {
    const client = await ways["2026-07-28"]([], {});
    expect(read(await client.callTool({ name: "search", arguments: {} })).value).toMatchObject({ where: "public", items: [{ name: "everyone" }] });
    expect(read(await client.callTool({ name: "search", arguments: { where: "mine" } }))).toMatchObject({ failed: true, value: { error: "sign_in_required", message: expect.stringContaining("then restarts this MCP server") } });
    expect(read(await client.callTool({ name: "search", arguments: { kind: "plugin" } }))).toMatchObject({ failed: true, value: { error: "usage", message: "kind has to be skill, instructions, agent or mcp." } });
    await client.close();
    expect(await m.run(m.home, ["mcp", "--write"])).toMatchObject({ status: 2, out: "" });
  }, 30_000);

  it("answers every line of the protocol, and ends when the input ends", async () => {
    const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
    const lines = [
      "{", '["a"]', { id: 1, method: "tools/list" }, { id: 2, method: "tools/list", params: { _meta: { ...meta, "io.modelcontextprotocol/protocolVersion": "1999-01-01" } } },
      { id: 3, method: "server/discover", params: { _meta: meta } }, { id: 4, method: "nope", params: { _meta: meta } }, { id: 5, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } },
      { id: 6, method: "tools/call", params: { _meta: meta, name: "search", arguments: { where: "public" } } }, { method: "notifications/cancelled", params: { requestId: 6 } },
      // A number that no request has yet is nothing to cancel
      { method: "notifications/cancelled", params: { requestId: 8 } },
      { id: 7, method: "initialize", params: { protocolVersion: "2020-01-01" } }, { id: 8, method: "ping" },
    ];
    const child = spawn(process.execPath, [CLI, "mcp"], { env: m.env as unknown as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stdin.end(lines.map((l) => (typeof l === "string" ? l : JSON.stringify({ jsonrpc: "2.0", ...l }))).join("\n") + "\n");
    expect(await new Promise((done) => child.on("close", done))).toBe(0);
    const answers = out.trim().split("\n").map((l) => JSON.parse(l));
    const by = (n: number) => answers.find((a) => a.id === n);
    expect(answers.filter((a) => a.id === null).map((a) => a.error.code)).toEqual([-32700, -32600]);
    expect([1, 2, 4, 5].map((n) => by(n).error.code)).toEqual([-32602, -32022, -32601, -32602]);
    expect(by(2).error.data).toEqual({ supported: ["2026-07-28"], requested: "1999-01-01" });
    expect(by(3).result).toMatchObject({ resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, cacheScope: "private" });
    expect(by(6)).toBeUndefined();
    expect(by(7).result.protocolVersion).toBe("2025-11-25");
    expect(by(8).result).toEqual({});
  }, 30_000);

  it("ends a message at a line feed only, however its bytes arrive", async () => {
    const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
    const text = "One\u2028two\u2029three é\n";
    const ask = (id: number, method: string, params: object) => JSON.stringify({ jsonrpc: "2.0", id, method, params: { _meta, ...params } });
    const child = spawn(process.execPath, [CLI, "mcp", "--write"], { env: { ...m.env, ...signedIn } as unknown as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    const first = new Promise((done) => child.stdout.on("data", (d) => (out += d)).once("data", done));
    // JSON.stringify leaves both separators as they are. The last message has no line feed
    const save = Buffer.from(ask(2, "tools/call", { name: "save_item", arguments: { kind: "instructions", files: [{ path: "AGENTS.md", text }] } }));
    const inside = save.indexOf("\u2028") + 1;
    child.stdin.write(Buffer.concat([Buffer.from(`${ask(1, "tools/list", {})}\r\n`), save.subarray(0, inside)]));
    await first;
    child.stdin.end(save.subarray(inside));
    expect(await new Promise((done) => child.on("close", done))).toBe(0);
    const answers = out.trim().split("\n").map((l) => JSON.parse(l));
    expect(answers.map((a) => [a.id, a.error])).toEqual([[1, undefined], [2, undefined]]);
    const made = read(answers[1].result);
    expect(made).toMatchObject({ failed: false, value: { version: 1, created: true } });
    const client = await ways["2026-07-28"]([]);
    expect(read(await client.callTool({ name: "get_item", arguments: { id: made.value.id } })).value.files[0].text).toBe(text);
    await client.close();
  }, 30_000);
});
