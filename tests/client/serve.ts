import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { hostname, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { handle } from "@/server/api/handler";
import { revokeFromOldClient } from "@/server/old-clients";
import { forgetRates } from "@/server/rate";

// The server of version 5 behind a real socket, folders to work in, and the
// built command line client as a process of its own.

export type Seen = { method: string; path: string; authorization: string | undefined; agent: string | undefined };
export type Served = {
  url: string; seen: Seen[];
  /** Answers in place of the server, or null to let it answer. */
  before: ((request: IncomingMessage, response: ServerResponse) => boolean | Promise<boolean>) | null;
  /** Runs when the server has done its work and before the answer goes out. True keeps the answer back. */
  after: ((request: IncomingMessage) => boolean) | null;
  close(): Promise<void>;
};

export async function serve(answer: ((request: Request) => Promise<Response>) | null = null): Promise<Served> {
  const served: Served = { url: "", seen: [], before: null, after: null, close: async () => {} };
  const server = createServer(async (request, response) => {
    const { authorization, "user-agent": agent } = request.headers;
    served.seen.push({ method: request.method!, path: request.url!, authorization, agent });
    if (await served.before?.(request, response)) return;
    const body = request.method === "GET" ? undefined : Buffer.concat(await request.toArray());
    const asked = new Request(`${served.url}${request.url}`, {
      method: request.method, body: body?.length ? body : undefined, headers: { ...(request.headers as Record<string, string>), "x-forwarded-for": "192.0.2.1" },
    });
    forgetRates();
    const got = answer ? await answer(asked) : request.url === "/api/cli-auth/revoke" ? await revokeFromOldClient(asked) : await handle(asked);
    const bytes = Buffer.from(await got.arrayBuffer());
    if (served.after?.(request)) return void request.socket.destroy();
    response.writeHead(got.status, Object.fromEntries(got.headers)).end(bytes);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  served.url = `http://localhost:${(server.address() as AddressInfo).port}`;
  served.close = () => new Promise((done) => { server.close(() => done()); server.closeAllConnections(); });
  return served;
}

export const CLI = resolve(process.cwd(), process.env.LYNXP_BIN ?? "cli/dist/index.js");
export type Ran = { status: number | null; out: string; err: string; json: any };

/** One person on one machine: a home folder of their own, and projects below another one. */
export class Machine {
  readonly base = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "lynxp-")));
  readonly home = join(this.base, "home");
  readonly env: Record<string, string>;
  constructor(readonly url: string, more: Record<string, string> = {}) {
    fs.mkdirSync(join(this.home, "AppData", "Roaming"), { recursive: true });
    const { PATH = "", SystemRoot, TEMP } = process.env;
    this.env = {
      PATH, HOME: this.home, USERPROFILE: this.home, APPDATA: join(this.home, "AppData", "Roaming"), LYNXPROMPT_API_URL: url, ...(SystemRoot && { SystemRoot }), ...(TEMP && { TEMP }), ...more,
    };
  }
  project(name: string): string {
    const folder = join(this.base, name);
    fs.mkdirSync(join(folder, ".git"), { recursive: true });
    return folder;
  }
  start(cwd: string, args: string[], env: Record<string, string> = {}) {
    return spawn(process.execPath, [CLI, ...args], { cwd, env: { ...this.env, ...env } as unknown as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "pipe"] });
  }
  run(cwd: string, args: string[], env: Record<string, string> = {}): Promise<Ran> {
    return new Promise((done, fail) => {
      const child = this.start(cwd, args, env);
      child.stdin.end();
      let [out, err] = ["", ""];
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("error", fail);
      child.on("close", (status) => {
        let value: unknown;
        if (args.includes("--json")) try { value = JSON.parse(out); } catch { value = undefined; }
        done({ status, out, err, json: value });
      });
    });
  }
  remove(): void { fs.rmSync(this.base, { recursive: true, force: true, maxRetries: 5 }); }
}

/** The name of the file with which a process holds a folder. */
const processes = process.platform === "linux" ? fs.readlinkSync("/proc/self/ns/pid") : "";
export const lockName = (pid: number, host = hostname() + processes): string => `.lock-${createHash("sha256").update(host).digest("hex").slice(0, 8)}-${pid}-${randomBytes(6).toString("hex")}`;
/** The number of a process that has just ended. */
export const endedPid = (): Promise<number> => new Promise((done) => {
  const child = spawn(process.execPath, ["-e", ""]);
  child.on("close", () => done(child.pid!));
});

export function put(folder: string, files: Record<string, string | Uint8Array>): void {
  for (const [path, data] of Object.entries(files)) {
    fs.mkdirSync(dirname(join(folder, path)), { recursive: true });
    fs.writeFileSync(join(folder, path), data);
  }
}
export const get = (folder: string, path: string): string => fs.readFileSync(join(folder, path), "utf8");
/** Every file below a folder with its text, without `.git`. */
export function tree(folder: string): Record<string, string> {
  return Object.fromEntries((fs.readdirSync(folder, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).filter((p) => !p.startsWith(join(folder, ".git") + sep))
    .map((p) => [p.slice(folder.length + 1).replaceAll("\\", "/"), fs.readFileSync(p, "utf8")] as const).sort(([a], [b]) => (a < b ? -1 : 1)));
}
