import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect } from "vitest";
import { parse } from "yaml";
import { sha256 } from "@/server/access";
import { openZip } from "../../packages/core/src";
import { FULL, tok, uploadFolder, type Rows } from "../import/fixture";
import { Browser, formOf } from "../server/browser";
import { belongs, checked, ORIGIN, request, type Answer, type As, type Ask } from "../server/world";

// Somebody who copies the commands out of the docs, one block after the other.
// The blocks run as they are written. Only the files of this repository and the
// chart come from the checkout, because the release that serves them is not out.

const checkout = process.cwd();
const RAW = "https://raw.githubusercontent.com/GeiserX/LynxPrompt/main/";
export const compose = parse(readFileSync(resolve(checkout, "docker-compose.selfhost.yml"), "utf8"), { merge: true });
export const POSTGRES: string = compose.services.postgres.image;
/** The last release of 4.x, which the upgrade guide starts from. */
export const OLD = "4.1.0";

export type Ran = { status: number | null; out: string; err: string };
const answer = (ran: ReturnType<typeof spawnSync>): Ran => ({ status: ran.status, out: String(ran.stdout), err: String(ran.stderr) });

/** Runs one program and wants it to end well. */
export function run(program: string, ...args: string[]): string {
  const ran = answer(spawnSync(program, args, { encoding: "utf8", maxBuffer: 1 << 28 }));
  if (ran.status !== 0) throw new Error(`${program} ${args.join(" ")}\n${ran.out}${ran.err}`);
  return ran.out;
}

/** The blocks of a page that a reader types, under their headings. */
export class Page {
  private readonly blocks: { heading: string; kind: string; code: string; used: boolean }[] = [];
  constructor(readonly file: string) {
    let heading = "";
    let open: { indent: string; kind: string; lines: string[] } | null = null;
    for (const line of readFileSync(resolve(checkout, file), "utf8").split("\n")) {
      const fence = /^( *)```(\w*)$/.exec(line);
      if (open && fence) {
        this.blocks.push({ heading, kind: open.kind, code: `${open.lines.join("\n")}\n`, used: false });
        open = null;
      } else if (fence) open = { indent: fence[1], kind: fence[2], lines: [] };
      else if (open) open.lines.push(line.startsWith(open.indent) ? line.slice(open.indent.length) : line);
      else heading = /^#+ (.*)$/.exec(line)?.[1] ?? heading;
    }
  }
  /** The blocks under a heading, and there have to be this many. */
  take(heading: string, count: number, kind = "sh"): string[] {
    const found = this.blocks.filter((b) => b.heading === heading && b.kind === kind);
    if (found.length !== count) throw new Error(`${this.file} has ${found.length} blocks under "${heading}", not ${count}`);
    return found.map((b) => ((b.used = true), b.code));
  }
  /** What nobody has run, by the first line. */
  get left(): string[] {
    return this.blocks.filter((b) => b.kind === "sh" && !b.used).map((b) => b.code.split("\n")[0]);
  }
}

export class Operator {
  readonly home = mkdtempSync(join(tmpdir(), "operator-"));
  private readonly state = join(this.home, ".state");
  private readonly bin = join(this.home, ".bin");
  cwd = this.home;

  /** `env` is what this person has exported in the terminal. */
  constructor(private readonly env: Record<string, string> = {}) {
    mkdirSync(this.bin);
    writeFileSync(this.state, "");
    this.shim("curl", `case "$*" in
  "-fsSL -o "*" ${RAW}"*) exec cp "${checkout}/\${4#${RAW}}" "$3" ;;
esac`);
    this.shim("helm", `[ "$1" != repo ] || exit 0
args=()
for arg in "$@"; do [ "$arg" = lynxprompt/lynxprompt ] && arg="${checkout}/charts/lynxprompt"; args+=("$arg"); done
set -- "\${args[@]}"`);
  }
  /** Puts something before the real program. */
  private shim(name: string, before: string): void {
    const real = spawnSync("which", [name], { encoding: "utf8" }).stdout.trim();
    writeFileSync(join(this.bin, name), `#!/bin/bash\n${before}\nexec "${real}" "$@"\n`);
    chmodSync(join(this.bin, name), 0o755);
  }

  /** One block in a terminal that keeps its folder, its variables and its functions. Nothing but the block itself stops it at an error. */
  try(block: string): Ran {
    const script = `. "${this.state}"\ncd "${this.cwd}"\n${block}\nended=$?\n{ declare -p OLD NEW; declare -f old; umask -p; } > "${this.state}" 2>/dev/null\npwd > "${this.state}.pwd"\nexit $ended\n`;
    const ran = answer(spawnSync("bash", ["-c", script], { encoding: "utf8", maxBuffer: 1 << 28, env: { ...process.env, ...this.env, HOME: this.home, PATH: `${this.bin}:${process.env.PATH}` } as NodeJS.ProcessEnv }));
    this.cwd = readFileSync(`${this.state}.pwd`, "utf8").trim();
    return ran;
  }
  do(...blocks: string[]): string {
    return blocks.map((block) => {
      const { status, out, err } = this.try(block);
      if (status !== 0) throw new Error(`This ended with ${status}:\n${block}\n${out}\n${err}\n${this.try("docker compose logs --tail 40 lynxprompt").out}`);
      return out;
    }).join("");
  }

  path = (...parts: string[]) => join(this.cwd, ...parts);
  read = (file: string) => readFileSync(this.path(file), "utf8");
  write = (file: string, text: string | Uint8Array) => writeFileSync(this.path(file), text);

  /** Writes a setting into .env the way a person does, or takes it out. */
  set(name: string, value: string | null): void {
    const lines = existsSync(this.path(".env")) ? this.read(".env").split("\n").filter(Boolean) : [];
    const at = lines.findIndex((line) => line.startsWith(`${name}=`));
    if (at >= 0) lines.splice(at, 1);
    if (value !== null) lines.splice(at >= 0 ? at : lines.length, 0, `${name}=${value}`);
    this.write(".env", `${lines.join("\n")}\n`);
  }
  get = (name: string) => new RegExp(`^${name}=(.*)$`, "m").exec(this.read(".env"))?.[1];
}

export const SERVER = "http://127.0.0.1:3000";
export const health = () => fetch(`${SERVER}/api/health`).then((r) => r.status, () => 0);

/** Waits until something is so. `expect.poll` works in a test only, and the installations start in hooks. */
export async function until(what: string, done: () => Promise<boolean>, seconds = 120): Promise<void> {
  for (const end = Date.now() + seconds * 1000; !(await done()); ) {
    if (Date.now() > end) throw new Error(`Not after ${seconds} s: ${what}`);
    await new Promise((next) => setTimeout(next, 1000));
  }
}

/** Nothing of version 5 may be there before a test makes it. What another one left has another password. */
export function nothingLeft(): void {
  const volumes = run("docker", "volume", "ls", "--quiet", "--filter", "name=lynxprompt5-").trim();
  if (volumes) throw new Error(`These volumes of version 5 are there already, and a test would write to them: ${volumes.split("\n").join(", ")}`);
}

/** Signs in by the mail that the try-out mailbox has caught. The requests of this session name its account, like the ones of a page. */
export async function signIn(email: string): Promise<As> {
  const browser = new Browser(SERVER);
  const { to } = await browser.start("email", { email });
  if (to !== `${ORIGIN}/signin?sent=1`) throw new Error(`No mail for ${email}: ${to}`);
  const query = new URLSearchParams({ query: `to:"${email}"` });
  let link: string | undefined;
  for (let tries = 0; !link && tries < 40; tries++) {
    const { messages } = await (await fetch(`http://127.0.0.1:8025/api/v1/search?${query}`)).json();
    if (messages[0]) link = /https?:\/\/\S+/.exec((await (await fetch(`http://127.0.0.1:8025/api/v1/message/${messages[0].ID}`)).json()).Text)?.[0];
    else await new Promise((next) => setTimeout(next, 250));
  }
  if (!link) throw new Error(`No link for ${email}`);
  const { action, fields } = formOf((await browser.go(link)).body);
  const end = await browser.go(action, fields);
  if (!browser.session.cookie) throw new Error(`No session for ${email}: ${end.to}`);
  await fetch(`http://127.0.0.1:8025/api/v1/messages`, { method: "DELETE" });
  belongs(browser.session, (await ask(browser.session, "GET", "/me")).body.account.id);
  return browser.session;
}

/** A request to the API, held against openapi.yaml. */
export async function ask(as: As, method: string, path: string, more: Ask = {}): Promise<Answer> {
  const made = request(as, method, path, more);
  const body = method === "GET" ? undefined : await made.arrayBuffer();
  return checked(method, path, await fetch(made.url.replace(ORIGIN, SERVER), { method, headers: made.headers, body }));
}

/** The texts in the files of an archive. */
export async function texts(as: As, path: string): Promise<Record<string, string>> {
  const { status, error, body, headers, bytes } = await ask(as, "GET", path);
  if (status !== 200 || headers.get("content-type") !== "application/zip") throw new Error(`GET ${path} gave ${status} ${error ?? "and no zip"} ${JSON.stringify(body?.details ?? {})}`);
  return Object.fromEntries(openZip(bytes, Infinity).map((e) => [e.shown, e.unpack(10_000_000)!.toString("utf8")]));
}

/** Everything of a volume as one number, so that any change shows. */
export const fingerprint = (volume: string) =>
  run("docker", "run", "--rm", "--network", "none", "-v", `${volume}:/v:ro`, "--entrypoint", "sh", POSTGRES, "-c", "cd /v && find . -type f -exec sha256sum {} + | sort | sha256sum").trim();

/** A password, key or token for this run only, in hexadecimal digits. */
export const made = (bytes = 20) => randomBytes(bytes).toString("hex");
/** The address of a database with a login. `place` is all that comes after it. */
export const login = (username: string, password: string, place: string) => Object.assign(new URL(`postgresql://${place}`), { username, password }).toString();

export const TOKEN = `lp_${made()}`;
/** The token of the first account goes on after the end of 2026, and the tests know it. */
export const users: Rows = { ...FULL, ApiToken: FULL.ApiToken.map((t) => (t.id === tok(1) ? { ...t, tokenHash: sha256(TOKEN), expiresAt: "2099-01-01T00:00:00.000Z" } : t)) };

/** The upload folder of 4.x, which everybody may read as in its image. */
export const uploads = () => {
  const folder = uploadFolder();
  chmodSync(folder, 0o755);
  return folder;
};

/** What is private to the operator, and what the container of the import has to read. */
export const modes = (operator: Operator) => {
  expect(operator.do("stat -c '%a %n' . copy .env copy/users.dump")).toBe("700 .\n700 copy\n600 .env\n600 copy/users.dump\n");
  // The runner has the same number as the user in the image, so a run alone would not show this
  expect(operator.do("find copy/uploads -type d ! -perm -o=rx -o -type f ! -perm -o=r")).toBe("");
};

/** What a person fills in, in the table of step 1. */
export const decide = (operator: Operator) => {
  for (const [name, value] of Object.entries({ NEXTAUTH_URL: "http://localhost:3000", TRUSTED_PROXY: "0", IMPORT_OLD_SIGN_IN: "mail,github,google", IMPORT_NEW_SIGN_IN: "mail,github,google", IMPORT_OLD_SIGN_UP: "open" })) operator.set(name, value);
};
