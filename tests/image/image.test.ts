// @vitest-environment node
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { request as open } from "node:http";
import { connect, type Socket } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import v1 from "../../spec/v1.json";
import { LIMITS, openZip, writeZip } from "../../packages/core/src";
import { Browser, formOf } from "../server/browser";
import { database, dropDatabases, logins } from "../server/databases";
import { mailbox } from "../server/mailbox";
import { belongs, checked, file, ORIGIN, request, skill, type Answer, type As, type Ask } from "../server/world";

// The image as it ships, over real connections. CI builds it and sets IMAGE.

const SERVER = "http://127.0.0.1:3000";
const EMAIL = "someone@example.com";
const NUMBERS = "https://numbers.example.com";

// As the compose file and the Helm chart run it
const LOCKED = ["--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--tmpfs", "/data/tmp:uid=1001,gid=1001"];

type Run = { name: string; child: ChildProcess; log: () => string; ended: Promise<number | null> };
/** Starts the image on the network of this machine. The values go in by name, so none is on the command line. */
function start(name: string, env: Record<string, string>, ...command: string[]): Run {
  const names = Object.keys(env).flatMap((key) => ["-e", key]);
  const child = spawn("docker", ["run", "--rm", "--network", "host", ...LOCKED, "--name", name, ...names, process.env.IMAGE!, ...command], { env: { ...process.env, ...env } });
  let text = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (text += data));
  return { name, child, log: () => text, ended: new Promise((done) => child.on("close", done)) };
}

/** Sends a request of the API to the image and holds the answer against openapi.yaml. */
async function ask(as: As, method: string, path: string, more: Ask = {}): Promise<Answer> {
  const made = request(as, method, path, more);
  const body = method === "GET" ? undefined : await made.arrayBuffer();
  return checked(method, path, await fetch(made.url.replace(ORIGIN, SERVER), { method, headers: made.headers, body }));
}
const texts = (answer: Answer) => Object.fromEntries(openZip(answer.bytes, Infinity).map((e) => [e.shown, e.unpack(1_000_000)!.toString("utf8")]));

describe.runIf(process.env.IMAGE)("the image", () => {
  const key = randomBytes(32).toString("hex");
  const secret = randomBytes(24).toString("hex");
  let server: Run;
  let env: Record<string, string>;
  let box: Awaited<ReturnType<typeof mailbox>>;
  const browser = new Browser(SERVER);
  let me: As;
  let place: string;
  let link: string;
  let used: As & { id: string };
  let thing: { id: string; collectionId: string };

  beforeAll(async () => {
    box = await mailbox();
    const { DATABASE_URL, DATABASE_OWNER_URL } = logins(await database("image"));
    env = {
      DATABASE_URL, DATA_ENCRYPTION_KEY: key, NEXTAUTH_SECRET: secret, NEXTAUTH_URL: ORIGIN,
      SMTP_HOST: "127.0.0.1", SMTP_PORT: `${box.port}`, SMTP_REQUIRE_TLS: "false", SMTP_FROM: "noreply@example.com",
      UMAMI_SCRIPT_URL: `${NUMBERS}/script.js`, NEXT_PUBLIC_UMAMI_WEBSITE_ID: "site",
    };
    // Before anything else: the server says what is missing, and makes no table itself
    const early = start("lynxprompt-test-early", env);
    expect(await early.ended, early.log()).toBe(1);
    expect(early.log()).toMatch(/fresh.*import.*migrate/);
    const fresh = start("lynxprompt-test-fresh", { ...env, DATABASE_OWNER_URL }, "node", "instance.cjs", "fresh");
    expect(await fresh.ended, fresh.log()).toBe(0);
    server = start("lynxprompt-test", env);
    for (let tries = 0; ; tries++) {
      if (await fetch(`${SERVER}/api/health`).then((r) => r.ok, () => false)) return;
      if (tries === 120 || server.child.exitCode !== null) throw new Error(`The server does not answer:\n${server.log()}`);
      await new Promise((done) => setTimeout(done, 500));
    }
  }, 120_000);
  afterAll(async () => {
    if (server) spawnSync("docker", ["rm", "-f", server.name]);
    await box?.close();
    await dropDatabases();
  }, 60_000);

  it("does not start without the key or with another one, and says why without a value", async () => {
    const { DATA_ENCRYPTION_KEY: _, ...without } = env;
    for (const [settings, reason] of [[without, "DATA_ENCRYPTION_KEY"], [{ ...env, DATA_ENCRYPTION_KEY: randomBytes(32).toString("hex") }, "InstanceError"]] as const) {
      const run = start(`lynxprompt-test-refused-${reason}`, { ...settings, PORT: "3999" });
      expect(await run.ended, run.log()).toBe(1);
      expect(run.log()).toContain(reason);
      for (const value of [secret, key, new URL(env.DATABASE_URL).pathname]) expect(run.log()).not.toContain(value);
    }
  }, 60_000);

  it("holds no package manager, and no file of its own that the server could change", async () => {
    const look = start("lynxprompt-test-look", {}, "sh", "-c", "for p in npm npx yarn corepack apk openssl; do command -v $p; done; find /app ! -type l \\( ! -user root -o -perm -o=w \\)");
    await look.ended;
    expect(look.log()).toBe("");
  });

  it("trusts the certificate authorities of the system", async () => {
    const look = start("lynxprompt-test-tls", {}, "node", "-e", "fetch('https://registry-1.docker.io/v2/').then((r) => console.log(r.status), (e) => console.log(e.cause?.code))");
    await look.ended;
    expect(look.log()).toBe("401\n");
  });

  it("signs in by a mail link", async () => {
    expect((await browser.start("email", { email: EMAIL })).to).toBe(`${ORIGIN}/signin?sent=1`);
    link = box.link(EMAIL)!;
    // Opening it shows a page. Its button signs in.
    const page = await browser.go(link);
    expect([page.status, browser.session.cookie]).toEqual([200, undefined]);
    // Its address holds the token, so it has no analytics. An open page has them
    expect(page.body).not.toContain(NUMBERS);
    expect(await (await fetch(`${SERVER}/public`)).text()).toContain(NUMBERS);
    const { action, fields } = formOf(page.body);
    expect((await new Browser(SERVER).go(`${action}?${new URLSearchParams(fields)}`)).to).toBe(`${ORIGIN}/signin?error=Verification`);
    expect((await new Browser(SERVER).go(action, fields, "https://example.com")).to).toBe(`${ORIGIN}/signin?error=Verification`);
    expect((await browser.go(action, fields)).to).toBe(`${ORIGIN}/library`);
    me = browser.session;
    const { account } = (await ask(me, "GET", "/me")).body;
    expect(account).toMatchObject({ email: EMAIL });
    belongs(me, account.id);
    // The link works once
    expect((await new Browser(SERVER).go(action, fields)).to).toContain("/signin?error=Verification");
  });

  it("reads with a token inside its collection and nowhere else", async () => {
    place = (await ask(me, "POST", "/collections", { json: { name: "Things" } })).body.id;
    const other = (await ask(me, "POST", "/collections", { json: { name: "Other" } })).body.id;
    const make = async (collectionId: string) => (await ask(me, "POST", "/items", { meta: { collectionId, kind: "skill" }, archive: skill("tidy-notes", file("a.txt", "one")) })).body;
    thing = await make(place);
    const hidden = await make(other);
    const made = await ask(me, "POST", "/tokens", { json: { name: "reader", role: "read", scope: "collection", collectionId: place } });
    expect(made.status).toBe(201);
    used = { id: made.body.token.id, bearer: made.body.secret };
    expect((await ask(used, "GET", `/items/${thing.id}`)).status).toBe(200);
    expect((await ask(used, "GET", `/items/${hidden.id}`)).error).toBe("not_found");
    expect((await ask({}, "GET", `/items/${thing.id}`)).status).not.toBe(200);
    expect((await ask(used, "POST", `/items/${thing.id}/versions`, { meta: { baseVersion: 1, baseCollectionId: place }, archive: skill() })).error).toBe("not_found");
  });

  const save = (baseVersion: number, text: string) =>
    ask(me, "POST", `/items/${thing.id}/versions`, { meta: { baseVersion, baseCollectionId: place }, archive: writeZip([file("a.txt", text)]) });

  it("takes one of two saves that start from the same version", async () => {
    const answers = await Promise.all(["two", "three"].map((text) => save(1, text)));
    expect(answers.map((a) => a.error ?? a.status).sort()).toEqual([201, "version_conflict"]);
    expect((await ask(me, "GET", `/items/${thing.id}`)).body.version).toBe(2);
  });

  it("restores an old version, and hands out both archives", async () => {
    expect((await ask(me, "POST", `/items/${thing.id}/versions/1/restore`, { json: { baseVersion: 2, baseCollectionId: place } })).body).toMatchObject({ created: true, item: { version: 3 } });
    const [now, second] = [await ask(used, "GET", `/items/${thing.id}/archive`), await ask(me, "GET", `/items/${thing.id}/versions/2/archive`)];
    expect(texts(now)).toMatchObject({ "a.txt": "one", "SKILL.md": expect.stringContaining("tidy-notes") });
    expect(["two", "three"]).toContain(texts(second)["a.txt"]);
  });

  it("refuses a body over the limit while it still arrives", async () => {
    let sent = 0;
    const { "content-type": _, ...headers } = Object.fromEntries(request(me, "POST", "/items").headers);
    const status = await new Promise<number>((done, failed) => {
      const upload = open(`${SERVER}/api/v2/items`, { method: "POST", headers: { ...headers, "content-type": "multipart/form-data; boundary=x" } }, (answer) => {
        done(answer.statusCode!);
        upload.destroy();
      });
      upload.on("error", failed);
      const chunk = Buffer.alloc(100_000);
      // Never ends by itself
      const more = () => {
        if (upload.destroyed) return;
        sent += chunk.length;
        upload.write(chunk, () => setTimeout(more, 1));
      };
      more();
    });
    expect(status).toBe(413);
    expect(sent).toBeGreaterThan(LIMITS.requestBytes);
    expect(sent).toBeLessThan(LIMITS.requestBytes * 3);
  }, 60_000);

  /** One request, and then another on the same connection. A proxy in front does this. */
  const twice = (method: string, path: string, headers: Record<string, string>, body: Buffer) =>
    new Promise<{ status: number; next: number | null }>((done, failed) => {
      const socket = connect(3000, "127.0.0.1");
      const head = (more: Record<string, string>, length: number) => `Host: localhost:3000\r\n${Object.entries({ ...more, "content-length": `${length}` }).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`;
      let got = "";
      let first: number | undefined;
      let asked = false;
      const end = (next: number | null) => {
        socket.destroy();
        if (first) done({ status: first, next });
        else failed(new Error(`${method} ${path}: no answer`));
      };
      socket.setTimeout(20_000, () => end(null));
      socket.on("error", () => {}).on("close", () => end(null));
      socket.on("data", (data) => {
        got += data.toString("latin1");
        // The rest of the first answer
        if (first && !asked) return;
        const status = /^HTTP\/1\.1 (\d+)[^]*?\r\n\r\n/.exec(got);
        if (!status) return;
        if (first) return end(Number(status[1]));
        first = Number(status[1]);
        setTimeout(() => {
          [got, asked] = ["", true];
          socket.write(`POST /api/v2/cli/logins HTTP/1.1\r\n${head({ "content-type": "application/json" }, 2)}{}`);
        }, 200);
      });
      socket.write(`${method} ${path} HTTP/1.1\r\n${head(headers, body.length)}`);
      socket.write(body);
    });

  it("answers the next request on the connection after one that it refused", async () => {
    const mine = Object.fromEntries(request(me, "POST", "/items").headers);
    const [json, form] = [{ "content-type": "application/json" }, { "content-type": "application/x-www-form-urlencoded" }];
    const upload = { "content-type": "multipart/form-data; boundary=x" };
    const cases: [number, string, string, Record<string, string>, number][] = [
      [413, "POST", "/api/v2/cli/logins", json, 600_000], [413, "POST", "/api/v2/cli/logins", json, 1_100_000], [413, "POST", "/api/v2/cli/logins", json, 3_000_000],
      [413, "POST", "/api/v2/items", { ...mine, ...upload }, 7_000_000],
      [401, "PATCH", "/api/v2/me", json, 3_000_000], [404, "POST", "/api/v2/nothing", json, 3_000_000], [415, "POST", "/api/v2/cli/logins", { "content-type": "text/plain" }, 3_000_000],
      [422, "GET", "/api/v2/me", mine, 3_000_000], [410, "POST", "/api/v1/user", json, 3_000_000], [401, "POST", "/api/cli-auth/revoke", json, 3_000_000],
      [302, "POST", "/api/auth/callback/email", { ...form, origin: ORIGIN }, 3_000_000], [302, "POST", "/api/auth/signin/email", form, 3_000_000],
    ];
    for (const [status, method, path, headers, size] of cases) {
      const answer = await twice(method, path, headers, Buffer.alloc(size, "a"));
      const where = `${method} ${path} ${size}`;
      expect(answer, where).toEqual({ status, next: 422 });
    }
  }, 120_000);

  /** A body that `more` goes on with after its first bytes. What came back, and how long the connection stayed. */
  const goesOn = (method: string, path: string, headers: Record<string, string>, start: number, more: (socket: Socket) => void) =>
    new Promise<{ answer: string; took: number; sent: number }>((done) => {
      let answer = "";
      const from = performance.now();
      const socket = connect(3000, "127.0.0.1");
      const timer = setInterval(() => !socket.destroyed && more(socket), 100);
      socket.on("data", (data) => { answer += data.toString("latin1"); });
      socket.on("error", () => {}).on("close", () => { clearInterval(timer); done({ answer, took: performance.now() - from, sent: socket.bytesWritten }); });
      socket.write(`${method} ${path} HTTP/1.1\r\nHost: localhost:3000\r\n${Object.entries({ ...headers, "content-length": "900000000" }).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`);
      socket.write(Buffer.alloc(start, "a"));
    });

  it("answers and closes the connection when the rest of a refused body goes on for long", async () => {
    const mine = Object.fromEntries(request(me, "POST", "/items").headers);
    const [json, upload] = [{ "content-type": "application/json" }, { ...mine, "content-type": "multipart/form-data; boundary=x" }];
    const [nothing, slowly, fast] = [() => {}, (s: Socket) => void s.write("a"), (s: Socket) => void (s.writableNeedDrain || s.write(Buffer.alloc(1_000_000, "a")))];
    const cases: [string, number, string, string, Record<string, string>, number, (socket: Socket) => void][] = [
      ["silent", 413, "POST", "/api/v2/cli/logins", json, 1_500_000, nothing], ["slow", 413, "POST", "/api/v2/cli/logins", json, 1_500_000, slowly], ["endless", 413, "POST", "/api/v2/cli/logins", json, 1_500_000, fast],
      ["slow upload", 413, "POST", "/api/v2/items", upload, 6_500_000, slowly], ["endless upload", 413, "POST", "/api/v2/items", upload, 6_500_000, fast],
      ["slow", 401, "PATCH", "/api/v2/me", json, 100_000, slowly], ["slow", 404, "POST", "/api/v2/nothing", json, 100_000, slowly], ["slow", 415, "POST", "/api/v2/cli/logins", { "content-type": "text/plain" }, 100_000, slowly],
    ];
    const all = await Promise.all(cases.map(async ([what, status, method, path, headers, start, more]) => ({ where: `${what} ${status}`, status, ...(await goesOn(method, path, headers, start, more)) })));
    for (const { where, status, answer, took, sent } of all) {
      expect(answer, where).toMatch(new RegExp(`^HTTP/1\\.1 ${status} `));
      expect(answer, where).toMatch(/\r\nconnection: close\r\n/i);
      expect(took, where).toBeLessThan(10_000);
      expect(sent, where).toBeLessThan(40_000_000);
    }
  }, 60_000);

  it("answers old clients and old addresses as v1.json says", async () => {
    for (const path of ["/api/v1/blueprints", "/api/cli-auth/init"]) {
      const gone = await fetch(SERVER + path, { method: "POST", body: "{}" });
      expect([gone.status, await gone.json()]).toEqual([v1.gone.status, v1.gone.body]);
    }
    const old = (as: As) => fetch(`${SERVER}/blueprints/bp_${thing.id}`, { redirect: "manual", headers: as.cookie ? { cookie: `next-auth.session-token=${as.cookie}` } : {} });
    const mine = await old(me);
    expect([mine.status, mine.headers.get("location")]).toEqual([307, `/c/${place}/${thing.id}`]);
    expect((await old({})).status).toBe(404);
    for (const [path, to] of [["/dashboard", "/library"], ["/auth/signin", "/signin"], ["/settings/billing", "/settings"]]) {
      const answer = await fetch(SERVER + path, { redirect: "manual" });
      expect([answer.status, answer.headers.get("location")], path).toEqual([307, to]);
    }
    for (const path of ["/blog", "/api/teams", "/api/user/profile/avatar/a/b.png", "/_next/image?url=%2Flynx-mark.png&w=64&q=75"]) expect((await fetch(SERVER + path)).status, path).toBe(404);
  });

  it("revokes the token of an old client", async () => {
    const revoke = () => fetch(`${SERVER}/api/cli-auth/revoke`, { method: "POST", headers: { authorization: `Bearer ${used.bearer}` } });
    expect(await (await revoke()).json()).toEqual({ success: true });
    expect((await revoke()).status).toBe(401);
    expect((await ask(used, "GET", `/items/${thing.id}`)).error).toBe("invalid_credential");
  });

  it("counts by the connection, whatever address a client writes", async () => {
    const statuses: number[] = [];
    for (let i = 0; i <= LIMITS.cliLoginsPerMinute; i++) {
      const forged = { "x-forwarded-for": `198.51.100.${i}`, "x-lynxprompt-connection": `198.51.100.${i}`, "cf-connecting-ip": `198.51.100.${i}` };
      statuses.push((await ask({}, "POST", "/cli/logins", { json: { codeChallenge: "a".repeat(43), machine: "laptop", role: "read", scope: "all" }, headers: forged })).status);
    }
    expect(statuses).toEqual([...Array(LIMITS.cliLoginsPerMinute).fill(201), 429]);
  });

  it("sends the security headers with a page", async () => {
    const { headers } = await fetch(`${SERVER}/no-such-page`);
    expect(headers.get("content-security-policy")).toMatch(/script-src 'self' 'nonce-/);
    expect(headers.get("x-frame-options")).toBe("DENY");
    expect(headers.get("strict-transport-security")).toContain("max-age=");
  });

  it("serves security.txt", async () => {
    const answer = await fetch(`${SERVER}/.well-known/security.txt`);
    expect([answer.status, answer.headers.get("content-type")]).toEqual([200, expect.stringMatching(/^text\/plain/)]);
    expect(await answer.text()).toBe(readFileSync("public/.well-known/security.txt", "utf8"));
  });

  it("wrote no address, token, key or content to its log", () => {
    const log = server.log();
    expect(log).toContain("Ready");
    for (const value of [EMAIL, me.cookie!, used.bearer!, key, secret, new URL(link).searchParams.get("token")!, "tidy-notes", "127.0.0.1", "198.51.100."]) expect(log).not.toContain(value);
  });
});
