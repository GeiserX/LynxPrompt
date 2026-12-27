import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { database, dropDatabases, logins } from "../server/databases";
import { mailbox } from "../server/mailbox";

// The site for the journeys: a new database, a mail server, and the image that
// IMAGE names. Without it the development server of this checkout.

const run = (command: string, args: string[], env: Record<string, string>) => {
  const child = spawn(command, args, { env: { ...process.env, ...env } });
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (log += data));
  // From the start, because a child that is gone says it only once
  const closed = new Promise<void>((done) => child.on("close", () => done()));
  let running = true;
  void closed.then(() => { running = false; });
  return { child, log: () => log, closed, running: () => running };
};

export default async function start(): Promise<() => Promise<void>> {
  // What was opened so far, the last one first. A start that fails closes it too
  const open: (() => unknown)[] = [];
  const stop = async () => {
    const failed: unknown[] = [];
    for (const close of open.splice(0).reverse()) await Promise.resolve().then(close).catch((error) => failed.push(error));
    if (failed.length) throw failed[0];
  };
  try {
    await serve(open);
    return stop;
  } catch (error) {
    await stop().catch(() => undefined);
    throw error;
  }
}

async function serve(open: (() => unknown)[]): Promise<void> {
  const [port, mailPort] = [Number(process.env.SITE_PORT ?? 3000), Number(process.env.SITE_PORT ?? 3000) + 1];
  const origin = `http://localhost:${port}`;
  const box = await mailbox();
  open.push(() => box.close());
  // The tests run in other processes and ask here for the link in a mail
  const links = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url!, "http://localhost");
    // It stands in for Umami too, which lets the pages of every site ask
    if (pathname === "/numbers/api/send") response.setHeader("Access-Control-Allow-Origin", "*").setHeader("Access-Control-Allow-Headers", "*");
    response.end(box.link(searchParams.get("to") ?? "") ?? "");
  }).listen(mailPort, "127.0.0.1");
  open.push(() => links.close());
  open.push(dropDatabases);
  // The site gets its own login only. The commands of the operator sign in as the owner
  const { DATABASE_URL, DATABASE_OWNER_URL } = logins(await database("web"));
  const legal = mkdtempSync(join(tmpdir(), "terms-"));
  open.push(() => rmSync(legal, { recursive: true }));
  const TERMS_FILE = join(legal, "terms.md");
  writeFileSync(TERMS_FILE, "What others may do with your files.\n", { mode: 0o644 });
  const env: Record<string, string> = {
    TERMS_FILE,
    DATABASE_URL, DATA_ENCRYPTION_KEY: randomBytes(32).toString("hex"), NEXTAUTH_SECRET: randomBytes(24).toString("hex"), NEXTAUTH_URL: origin,
    SMTP_HOST: "127.0.0.1", SMTP_PORT: `${box.port}`, SMTP_REQUIRE_TLS: "false", SMTP_FROM: "noreply@example.com", TRUSTED_PROXY: "1", PORT: `${port}`, CONTACT_EMAIL: "operator@example.com",
    UMAMI_SCRIPT_URL: `http://localhost:${mailPort}/numbers/script.js`, NEXT_PUBLIC_UMAMI_WEBSITE_ID: "journeys",
  };
  // For what a journey does as the operator
  process.env.SITE_OWNER_URL = DATABASE_OWNER_URL;
  const fresh = spawnSync(resolve("node_modules/.bin/tsx"), ["src/server/command.ts", "fresh"], { encoding: "utf8", env: { ...process.env, ...env, DATABASE_OWNER_URL } });
  if (fresh.status !== 0) throw new Error(fresh.stderr);

  const name = "lynxprompt-web";
  const image = process.env.IMAGE;
  const server = image
    ? run("docker", ["run", "--rm", "--network", "host", "--name", name, "-v", `${TERMS_FILE}:${TERMS_FILE}:ro`, ...Object.keys(env).flatMap((key) => ["-e", key]), image], env)
    : run(resolve("node_modules/.bin/next"), ["dev", "-p", `${port}`], env);
  open.push(async () => {
    if (image) spawnSync("docker", ["rm", "-f", name]);
    else server.child.kill("SIGTERM");
    await server.closed;
  });
  for (let tries = 0; ; tries++) {
    if (await fetch(`${origin}/api/health`).then((r) => r.ok, () => false)) break;
    if (tries === 240 || !server.running()) throw new Error(`The server does not answer:\n${server.log()}`);
    await new Promise((done) => setTimeout(done, 500));
  }
  if (process.env.SITE_LOG) server.child.stdout.pipe(process.stdout), server.child.stderr.pipe(process.stderr);
}
