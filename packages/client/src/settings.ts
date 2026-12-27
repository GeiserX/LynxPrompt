import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { nextTry, patience, tryLock, type Lock } from "./lock";
import { Problem } from "./problem";
import { OFFICIAL, originOf } from "./server";
import { commandText, line } from "./text";

// The one place for logins and for what a person agreed to: two files in the
// settings folder of the person, outside every repository.

export type Env = Record<string, string | undefined>;
export type Login = { token: string; id?: string; role?: "read" | "write"; collectionId?: string | null; expiresAt?: string; name?: string };
export type Logins = {
  format: 1;
  /** The server of every command. Null is the official one. */
  server: string | null;
  /** Servers with plain http that the person confirmed on this machine. */
  confirmed: string[];
  logins: Record<string, Login>;
};
/** What the person agreed to for one place on this machine: to receive, to send, and to a version of someone else. `version` is no answer: the files there come from that version. */
export type Approval = { receive?: true; send?: true; agreed?: number; version?: number };
/** By server, item and place on this machine. */
export type Approvals = { format: 1; places: Record<string, Record<string, Record<string, Approval>>> };

export function homeFolder(env: Env = process.env, platform: NodeJS.Platform = process.platform): string | null {
  let home = platform === "win32" ? env.USERPROFILE : env.HOME;
  try {
    home ||= homedir();
  } catch { /* Without USERPROFILE, Windows may know none */ }
  return home && isAbsolute(home) ? home : null;
}

export function settingsFolder(env: Env = process.env, platform: NodeJS.Platform = process.platform): string {
  const named = env.LYNXPROMPT_CONFIG_DIR;
  if (named) {
    if (isAbsolute(named)) return resolve(named);
    throw new Problem("settings", line`LYNXPROMPT_CONFIG_DIR has to be an absolute path, but it is ${named}.`);
  }
  const base = platform === "win32" ? env.APPDATA : env.XDG_CONFIG_HOME;
  if (base && isAbsolute(base)) return join(base, "lynxprompt");
  const home = homeFolder(env, platform);
  if (!home) throw new Problem("settings", line`No home folder was found for the settings. Set LYNXPROMPT_CONFIG_DIR to a folder of your own.`);
  return join(home, platform === "win32" ? "AppData/Roaming" : ".config", "lynxprompt");
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

export class Settings {
  constructor(readonly env: Env = process.env, readonly platform: NodeJS.Platform = process.platform) {}

  /** False when no folder for settings can be found, as in a container without a home folder. */
  get usable(): boolean {
    try {
      return Boolean(this.folder());
    } catch {
      return false;
    }
  }
  private folder() { return settingsFolder(this.env, this.platform); }

  private read<T extends { format: 1 }>(name: string, empty: T, good: (value: Record<string, unknown>) => boolean): T {
    const path = join(this.folder(), name);
    let text: string;
    try {
      text = fs.readFileSync(path, "utf8");
    } catch (error) {
      if (codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR") return empty;
      throw new Problem("settings", line`${path} cannot be read (${codeOf(error) ?? "unknown"}).`);
    }
    try {
      const value: unknown = JSON.parse(text);
      if (isObject(value) && value.format === 1 && good(value)) return value as T;
    } catch { /* Said below, for both cases */ }
    throw new Problem("settings", line`${path} is not a file that this version understands. Nothing was changed. Repair it, or move it away and run ${commandText("login")} again.`);
  }

  logins(): Logins {
    return this.read<Logins>("logins.json", { format: 1, server: null, confirmed: [], logins: {} }, (v) =>
      (v.server === null || typeof v.server === "string") && Array.isArray(v.confirmed) && isObject(v.logins) && Object.values(v.logins).every((l) => isObject(l) && typeof l.token === "string"));
  }
  approvals(): Approvals {
    return this.read<Approvals>("approvals.json", { format: 1, places: {} }, (v) => isObject(v.places) && Object.values(v.places).every((items) => isObject(items) && Object.values(items).every(isObject)));
  }
  changeLogins(change: (value: Logins) => void): void { this.change("logins.json", () => this.logins(), change); }
  changeApprovals(change: (value: Approvals) => void): void { this.change("approvals.json", () => this.approvals(), change); }

  /** Reads again behind a lock, so two commands at once do not lose what the other one wrote. */
  private change<T>(name: string, read: () => T, change: (value: T) => void): void {
    const folder = this.folder();
    const temporary = join(folder, `${name}.${randomBytes(6).toString("hex")}.tmp`);
    let lock: Lock | undefined;
    try {
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      for (const isEnough = patience(); !lock; ) {
        const got = tryLock(folder);
        if (!("text" in got)) lock = got;
        else if (isEnough()) throw new Problem("settings", line`Another command is changing the settings right now. ${got.text}`);
        else pause(nextTry());
      }
      const value = read();
      change(value);
      fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600, flush: true });
      renamed(temporary, join(folder, name));
    } catch (error) {
      if (error instanceof Problem) throw error;
      throw new Problem("settings", line`The settings in ${folder} cannot be written (${codeOf(error) ?? "unknown"}). Check who owns the folder and that the disk has room, or set LYNXPROMPT_CONFIG_DIR to a folder of your own.`);
    } finally {
      fs.rmSync(temporary, { force: true });
      lock?.release();
    }
  }

  // ---- the settings of 4.x, read as they are and changed only to forget a login

  private oldPath(): string | null {
    const home = homeFolder(this.env, this.platform);
    const { APPDATA, XDG_CONFIG_HOME } = this.env;
    if (this.platform === "win32") return APPDATA || home ? join(APPDATA || join(home!, "AppData/Roaming"), "lynxprompt-nodejs/Config/config.json") : null;
    if (this.platform === "darwin") return home && join(home, "Library/Preferences/lynxprompt-nodejs/config.json");
    return XDG_CONFIG_HOME || home ? join(XDG_CONFIG_HOME || join(home!, ".config"), "lynxprompt-nodejs/config.json") : null;
  }
  private readOld(): Record<string, unknown> {
    try {
      const value: unknown = JSON.parse(fs.readFileSync(this.oldPath() ?? "", "utf8"));
      return isObject(value) ? value : {};
    } catch {
      return {};
    }
  }
  /** The server and the logins that 4.x saved. An address that this version does not take is left out. */
  old(): { server: string | null; logins: Map<string, string>; all: { origin: string; token: string }[] } {
    const value = this.readOld();
    const origin = (address: unknown) => {
      try {
        return typeof address === "string" ? originOf(address).origin : null;
      } catch {
        return null;
      }
    };
    const logins = new Map<string, string>();
    const all: { origin: string; token: string }[] = [];
    const add = (address: unknown, token: unknown) => {
      const at = origin(address);
      if (!at || !isToken(token)) return;
      all.push({ origin: at, token });
      if (!logins.has(at)) logins.set(at, token);
    };
    const tokens = isObject(value.tokens) ? Object.entries(value.tokens) : [];
    // The official address first: an older one of the same server does not win over it
    tokens.sort(([a], [b]) => Number(b === OFFICIAL) - Number(a === OFFICIAL)).forEach(([at, login]) => add(at, isObject(login) && login.token));
    add(value.tokenApiUrl ?? value.apiUrl ?? OFFICIAL, value.token);
    return { server: origin(value.apiUrl), logins, all };
  }

  /** These logins of the server, in both files. One that another command saved meanwhile stays. */
  forget(server: string, tokens: Set<string>): void {
    if (this.logins().logins[server]) this.changeLogins((v) => { if (tokens.has(v.logins[server]?.token ?? "")) delete v.logins[server]; });
    if (this.old().logins.has(server)) this.forgetOld(server, tokens);
  }
  forgetOld(server: string, tokens: Set<string>): void {
    const path = this.oldPath()!;
    const value = this.readOld();
    const same = (address: unknown, token: unknown) => {
      try {
        return originOf(String(address)).origin === server && (!isToken(token) || tokens.has(token));
      } catch {
        return false;
      }
    };
    if (isObject(value.tokens)) for (const [at, login] of Object.entries(value.tokens)) if (same(at, isObject(login) && login.token)) delete value.tokens[at];
    if (same(value.tokenApiUrl ?? value.apiUrl ?? OFFICIAL, value.token)) for (const key of ["token", "tokenApiUrl", "user"]) delete value[key];
    const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(value, null, "\t"), { flag: "wx", mode: 0o600 });
      renamed(temporary, path);
    } catch (error) {
      throw new Problem("settings", line`The login that version 4 saved in ${path} cannot be removed (${codeOf(error) ?? "unknown"}). Delete it by hand.`);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }
}

/** What can stand in a header. The form of a token is up to the server. */
export const isToken = (value: unknown): value is string => typeof value === "string" && /^[\x21-\x7e]{1,500}$/.test(value);

/** Renames over the old file. Windows refuses while another program has it open, which mostly ends in a moment. */
export function renamed(from: string, to: string): void {
  for (let tries = 0; ; tries++) {
    try {
      return fs.renameSync(from, to);
    } catch (error) {
      if (process.platform !== "win32" || tries === 20 || !["EPERM", "EACCES", "EBUSY"].includes(codeOf(error) ?? "")) throw error;
      pause(25 * (tries + 1));
    }
  }
}
