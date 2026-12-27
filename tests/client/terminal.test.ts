// @vitest-environment node
import { execFile } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { manifestOf, writeZip } from "../../packages/core/src";
import { CLI, get, Machine, serve, tree, type Served } from "./serve";

// The question in a real terminal. Windows has no program that lends one to a test.

const ID = "0f8fad5bd9cb469fa16570867728950e";
const files = [{ path: "SKILL.md", data: Buffer.from("---\nname: tidy\ndescription: d\n---\n"), executable: false }, { path: "run.sh", data: Buffer.from("echo hi\n"), executable: true }];
const PTY = `
import os, pty, sys
answer, argv, seen, sent = sys.argv[1].encode(), sys.argv[2:], b"", False
pid, fd = pty.fork()
if pid == 0: os.execv(argv[0], argv)
while True:
    try: part = os.read(fd, 1024)
    except OSError: break
    if not part: break
    seen += part
    if b"[y/N]" in seen and not sent:
        sent = True
        os.write(fd, answer)
sys.stdout.write(seen.decode())
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;

describe.skipIf(process.platform === "win32")("a question in a terminal", () => {
  let server: Served, m: Machine;
  beforeAll(async () => {
    server = await serve(async (request) => {
      const { pathname } = new URL(request.url);
      const TIME = "2026-01-05T10:00:00.000Z";
      if (pathname.endsWith("/archive")) return new Response(new Uint8Array(writeZip(files)), { headers: { "x-item-version": "1" } });
      return Response.json({ id: ID, collectionId: "c1", mine: false, kind: "skill", name: "tidy", description: null, version: 1, size: 1, fileCount: 2, createdAt: TIME, updatedAt: TIME, manifest: manifestOf(files) });
    });
    m = new Machine(server.url);
  });
  afterAll(async () => {
    m.remove();
    await server.close();
  });
  const answer = (typed: string, folder: string) => new Promise<{ status: number; out: string }>((done) =>
    execFile("python3", ["-c", PTY, typed, process.execPath, CLI, "pull", ID], { cwd: folder, env: m.env as unknown as NodeJS.ProcessEnv }, (error, out) => done({ status: error ? Number(error.code) : 0, out })));

  it("tells a person that the MCP server is ready, and an agent nothing", async () => {
    const show = (program: string, args: string[]) => new Promise<string>((done) => {
      const child = execFile(program, args, { env: m.env as unknown as NodeJS.ProcessEnv }, (_, out, err) => done(out + err));
      child.stdin!.end();
    });
    const READY = "Ready, and waiting for an agent.";
    // Ctrl-C as soon as the line is there
    expect(await show("python3", ["-c", PTY.replace("[y/N]", "Ctrl-C ends it"), "\u0003", process.execPath, CLI, "mcp"])).toContain(READY);
    expect(await show(process.execPath, [CLI, "mcp"])).toBe("");
  }, 20_000);

  it.each([["n\r", 2], ["\r", 2], ["\u0003", 2], ["\u0004", 2], ["y\r", 0]] as const)("takes %j", async (typed, status) => {
    const folder = m.project(`p${status}-${typed.charCodeAt(0)}`);
    const got = await answer(typed, folder);
    expect(got.out).toMatch(/run\.sh {2}8 bytes {2}can be executed, a script/);
    expect(got.status, got.out).toBe(status);
    if (status) expect(tree(folder)).toEqual({});
    else expect(get(folder, ".agents/skills/tidy/run.sh")).toBe("echo hi\n");
  }, 20_000);
});
