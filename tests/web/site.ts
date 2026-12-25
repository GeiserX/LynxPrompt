import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { database, dropDatabases, logins } from "../server/databases";
import { mailbox } from "../server/mailbox";

// The site for the journeys: a new database, a mail server, and the image that
// IMAGE names. Without it the development server of this checkout.

const run = (command: string, args: string[], env: Record<string, string>) => {
  const child = spawn(command, args, { env: { ...process.env, ...env } });
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (log += data));
  return { child, log: () => log };
};

export default async function start(): Promise<() => Promise<void>> {
  const [port, mailPort] = [Number(process.env.SITE_PORT ?? 3000), Number(process.env.SITE_PORT ?? 3000) + 1];
  const origin = `http://localhost:${port}`;
  const box = await mailbox();
  // The tests run in other processes and ask here for the link in a mail
  const links = createServer((request, response) => {
    response.end(box.link(new URL(request.url!, "http://localhost").searchParams.get("to") ?? "") ?? "");
  }).listen(mailPort, "127.0.0.1");
  // The site gets its own login only. The commands of the operator sign in as the owner
  const { DATABASE_URL, DATABASE_OWNER_URL } = logins(await database("web"));
  const env: Record<string, string> = {
    DATABASE_URL, DATA_ENCRYPTION_KEY: randomBytes(32).toString("hex"), NEXTAUTH_SECRET: randomBytes(24).toString("hex"), NEXTAUTH_URL: origin,
    SMTP_HOST: "127.0.0.1", SMTP_PORT: `${box.port}`, SMTP_FROM: "noreply@example.com", TRUSTED_PROXY: "1", PORT: `${port}`, CONTACT_EMAIL: "operator@example.com",
  };
  // For what a journey does as the operator
  process.env.SITE_OWNER_URL = DATABASE_OWNER_URL;
  const fresh = spawnSync(resolve("node_modules/.bin/tsx"), ["src/server/command.ts", "fresh"], { encoding: "utf8", env: { ...process.env, ...env, DATABASE_OWNER_URL } });
  if (fresh.status !== 0) throw new Error(fresh.stderr);

  const name = "lynxprompt-web";
  const image = process.env.IMAGE;
  const server = image
    ? run("docker", ["run", "--rm", "--network", "host", "--name", name, ...Object.keys(env).flatMap((key) => ["-e", key]), image], env)
    : run(resolve("node_modules/.bin/next"), ["dev", "-p", `${port}`], env);
  const stop = async () => {
    if (image) spawnSync("docker", ["rm", "-f", name]);
    else server.child.kill("SIGTERM");
    if (server.child.exitCode === null) await new Promise((done) => server.child.on("close", done));
    links.close();
    await box.close();
    await dropDatabases();
  };
  for (let tries = 0; ; tries++) {
    if (await fetch(`${origin}/api/health`).then((r) => r.ok, () => false)) break;
    if (tries === 240 || server.child.exitCode !== null) {
      await stop();
      throw new Error(`The server does not answer:\n${server.log()}`);
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  if (process.env.SITE_LOG) server.child.stdout.pipe(process.stdout), server.child.stderr.pipe(process.stderr);
  return stop;
}
