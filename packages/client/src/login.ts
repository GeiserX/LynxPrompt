import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { LIMITS } from "../../core/src";
import { Api, isId } from "./api";
import { Connection } from "./http";
import { isProblem, Problem } from "./problem";
import { OFFICIAL, originOf } from "./server";
import { isToken, Settings, type Env, type Login } from "./settings";
import { commandText, count, line } from "./text";
import type { Ui } from "./ui";

export type Context = { ui: Ui; settings: Settings; userAgent: string };
export type From = "environment" | "settings" | "version 4" | "link";
export type Session = { origin: string; token: string | null; from: From; api: Api };

const connect = (context: Context, origin: string, token: string | null): Api => {
  const connection = new Connection(origin, token, context.userAgent, context.settings.env);
  connection.onWait = (seconds) => context.ui.tell(line`${origin} asks to wait ${count(seconds, "second")}.`);
  return new Api(connection);
};

/** Plain http to a private network counts only after the person confirmed that server on this machine. */
async function confirmed({ ui, settings }: Context, address: string): Promise<string> {
  const { origin, ask } = originOf(address);
  if (!ask || settings.logins().confirmed.includes(origin)) return origin;
  const yes = await ui.ask(line`Use ${origin} anyway?`, [line`${origin} has no https. Everyone in that network can read the token and the files on the way.`]);
  if (!yes) throw new Problem("not_confirmed", yes === null
    ? line`${origin} has no https, and nobody confirmed it on this machine. Run ${commandText("login", { server: origin })} in a terminal once.`
    : line`${origin} was not confirmed. Nothing was sent.`);
  settings.changeLogins((v) => { if (!v.confirmed.includes(origin)) v.confirmed.push(origin); });
  return origin;
}

/**
 * The server and the token of one command. They are read here once: a command
 * that runs keeps them when the saved server changes meanwhile. `address` is a
 * server that the person typed for this command. The environment wins over it,
 * and it does not become the saved one. `link` is the credential of a share
 * link to that server, and no login is used then.
 */
export async function openSession(context: Context, address?: string, link?: string): Promise<Session> {
  const { env } = context.settings;
  const make = (origin: string, token: string | null, from: From): Session => ({ origin, token, from, api: connect(context, origin, token) });
  if (link !== undefined) return make(await confirmed(context, address!), link, "link");
  const named = env.LYNXPROMPT_API_URL?.trim();
  const token = env.LYNXPROMPT_TOKEN?.trim();
  if (token && !named) throw new Problem("settings", line`LYNXPROMPT_TOKEN is set without LYNXPROMPT_API_URL. Set both, so the token goes to the server it belongs to.`);
  if (token && !isToken(token)) throw new Problem("settings", line`LYNXPROMPT_TOKEN does not hold a token.`);
  if (named) {
    const origin = await confirmed(context, named);
    if (token) return make(origin, token, "environment");
    return make(origin, ...saved(context.settings, origin));
  }
  const { server } = context.settings.logins();
  const origin = await confirmed(context, address ?? server ?? context.settings.old().server ?? OFFICIAL);
  return make(origin, ...saved(context.settings, origin));
}

function saved(settings: Settings, origin: string): [string | null, From] {
  const login = settings.logins().logins[origin];
  if (login && isToken(login.token)) return [login.token, "settings"];
  const old = settings.old().logins.get(origin);
  return old ? [old, "version 4"] : [null, "settings"];
}

/** Every login of a server that this machine has, in the files of this version and of version 4. */
const tokensOf = (settings: Settings, origin: string) => new Set([settings.logins().logins[origin]?.token, ...settings.old().all.filter((l) => l.origin === origin).map((l) => l.token)].filter(isToken));

/** A share link names a server and holds its own credential. Both are for one command and are not saved. */
export function linkOf(address: string): { origin: string; token: string } | null {
  const match = /^(https?:\/\/[^/?#\s]+)\/share\/?#(lpr_[0-9a-f]{64})$/i.exec(address);
  // The scheme has no case, and a secret has one
  return match && match[2] === match[2].toLowerCase() ? { origin: originOf(match[1]).origin, token: match[2] } : null;
}

export type LoginOptions = {
  server?: string; readOnly?: boolean; collection?: string; days?: number; browser?: boolean;
  /** Shows the page and the code in a window of the caller. This client then prints neither and starts no browser. */
  show?: (page: string, code: string) => void;
  /** Ends the wait for the person. Nothing is saved then, and a login that is here already stays. */
  signal?: AbortSignal;
};

export async function login(context: Context, options: LoginOptions = {}): Promise<{ server: string; role: string; collectionId: string | null; expiresAt: string }> {
  const { ui, settings } = context;
  const { signal } = options;
  const { env } = settings;
  if (env.LYNXPROMPT_TOKEN) throw new Problem("settings", line`LYNXPROMPT_TOKEN is set, and it wins over a saved login. Remove it first.`);
  if (options.days !== undefined && !(Number.isInteger(options.days) && options.days >= 1 && options.days <= LIMITS.tokenDaysMax)) throw new Problem("usage", line`A login lives 1 to ${LIMITS.tokenDaysMax} days.`);
  if (options.collection !== undefined && !isId(options.collection)) throw new Problem("bad_id", line`${options.collection} is not the id of a collection.`);
  const current = settings.logins();
  const origin = await confirmed(context, options.server ?? (env.LYNXPROMPT_API_URL?.trim() || current.server || settings.old().server || OFFICIAL));
  // Both files can hold a login of this server
  const before = tokensOf(settings, origin);

  const verifier = randomBytes(48).toString("base64url");
  const api = connect(context, origin, null);
  /** An answer of the server, unless the signal comes first. A token that is on its way then is ended there, because nobody would know it. */
  const ask = async (path: string, json: object): Promise<Awaited<ReturnType<Connection["ask"]>>> => {
    const stopped = () => new Problem("stopped", line`Stopped. Nothing was changed on this machine.`);
    if (signal?.aborted) throw stopped();
    const asked = api.connection.ask(path, { method: "POST", json });
    let stop = () => {};
    const isStopped = new Promise<void>((done) => { stop = done; });
    signal?.addEventListener("abort", stop);
    try {
      await Promise.race([asked, isStopped]);
    } finally {
      signal?.removeEventListener("abort", stop);
    }
    if (!signal?.aborted) return asked;
    void asked.then(({ body }) => (isToken(body?.secret) ? revoke(connect(context, origin, body.secret)) : null)).catch(() => {}).finally(() => api.connection.close());
    throw stopped();
  };
  // A settings folder that cannot be written is told before the person signs in
  settings.changeLogins(() => {});
  const answer = (await ask("/api/v2/cli/logins", {
    codeChallenge: createHash("sha256").update(verifier).digest("base64url"), machine: machineName(), role: options.readOnly ? "read" : "write",
    ...(options.collection === undefined ? { scope: "all" } : { scope: "collection", collectionId: options.collection }),
    ...(options.days !== undefined && { expiresInDays: options.days }),
  })).body;
  const ends = Date.parse(answer?.expiresAt);
  if (!isId(answer?.loginId) || typeof answer.code !== "string" || !/^[A-Z0-9]{8}$/.test(answer.code) || typeof answer.intervalSeconds !== "number" || !(answer.intervalSeconds >= 0 && answer.intervalSeconds <= 60) || typeof answer.expiresAt !== "string" || Number.isNaN(ends)) {
    throw new Problem("answer_refused", line`${origin} sent an answer that this client does not understand. Check that the client and the server are up to date.`);
  }
  const page = `${origin}/signin?cli=${answer.loginId}`;
  const code = `${answer.code.slice(0, 4)}-${answer.code.slice(4)}`;
  if (options.show) options.show(page, code);
  else {
    ui.tell(line`Open this page and type the code:`);
    ui.tell(line`  ${page}`);
    ui.tell(line`  Code: ${code}`);
    if (options.browser !== false) openBrowser(page, env);
  }

  // The clock of the server and the one here may differ, so the time is counted from now
  const until = Date.now() + LIMITS.cliLoginMinutes * 60_000 + 10_000;
  let fresh: Login;
  for (;;) {
    // The signal ends this wait too, and the next question then stops
    await wait(Math.max(answer.intervalSeconds, 0.05) * 1000, undefined, { signal }).catch(() => {});
    if (Date.now() > until) throw new Problem("login_closed", line`Nobody approved the login in time. Run ${commandText("login", { server: origin })} again.`);
    try {
      const { status, body } = await ask(`/api/v2/cli/logins/${answer.loginId}/token`, { codeVerifier: verifier });
      if (status === 202) continue;
      const { token, secret } = body ?? {};
      if (!isToken(secret) || !isId(token?.id) || !["read", "write"].includes(token.role) || typeof token.expiresAt !== "string") {
        throw new Problem("answer_refused", line`${origin} sent a login that this client does not understand. Revoke it at ${origin}/settings.`);
      }
      fresh = { token: secret, id: token.id, role: token.role, collectionId: isId(token.collectionId) ? token.collectionId : null, expiresAt: token.expiresAt, name: String(token.name) };
      break;
    } catch (error) {
      // The network of a laptop comes and goes while someone types a code
      if (isProblem(error, "network", "unavailable")) continue;
      if (!isProblem(error, "login_closed")) throw error;
      const why: Record<string, string> = { denied: "It was denied in the browser.", expired: "Nobody approved it in time.", too_many_tries: "The code was wrong too often.", collected: "It was collected already." };
      throw new Problem("login_closed", line`The login has ended. ${why[String(error.details.reason)] ?? "The server closed it."} Run ${commandText("login", { server: origin })} again.`, error.details);
    }
  }

  try {
    settings.changeLogins((v) => {
      // Another command may have signed in meanwhile, and its login goes too
      const now = v.logins[origin]?.token;
      if (now) before.add(now);
      v.logins[origin] = fresh;
      v.server = origin;
    });
  } catch (error) {
    await revoke(connect(context, origin, fresh.token)).catch(() => {});
    throw error;
  }
  for (const old of before) if (old !== fresh.token) {
    // The new login is saved already, so an old one that stays is worth a line and no failure
    await revoke(connect(context, origin, old)).catch(() => ui.tell(line`An older login of this machine could not be revoked. Look at ${origin}/settings.`));
  }
  if (settings.old().logins.has(origin)) {
    try {
      settings.forgetOld(origin, before);
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      ui.tell(error.line);
    }
  }
  api.connection.close();
  return { server: origin, role: fresh.role!, collectionId: fresh.collectionId ?? null, expiresAt: fresh.expiresAt! };
}

/** Ends the token on the server. A server of version 4 knows only the old address. */
async function revoke(api: Api): Promise<"revoked" | "not live"> {
  try {
    await api.connection.ask("/api/v2/token", { method: "DELETE" });
  } catch (error) {
    if (isProblem(error, "invalid_credential")) return "not live";
    if (!isProblem(error, "not_lynxprompt", "not_found", "method_not_allowed")) throw error;
    await api.connection.ask("/api/cli-auth/revoke", { method: "POST" });
  } finally {
    api.connection.close();
  }
  return "revoked";
}

/** Revokes on the server first. Only `local` forgets a login that the server did not take back. `server` is the one that the person agreed to. */
export async function logout(context: Context, options: { server?: string; local?: boolean } = {}): Promise<{ server: string; revoked: boolean }> {
  const { settings } = context;
  const session = await openSession(context);
  const { origin } = session;
  // Another command may have chosen another server since the person was asked
  if (options.server !== undefined && originOf(options.server).origin !== origin) throw new Problem("other_server", line`This machine uses ${origin} now, and not ${options.server}. Nothing was changed.`);
  if (session.from === "environment") throw new Problem("settings", line`The login comes from LYNXPROMPT_TOKEN. Remove the variable, and revoke the token at ${origin}/settings.`);
  if (!session.token) throw new Problem("no_login", line`This machine has no login for ${origin}. Nothing was changed.`);
  const tokens = tokensOf(settings, origin);
  let revoked = true;
  for (const token of tokens) {
    try {
      await revoke(connect(context, origin, token));
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      if (!options.local) throw new Problem(error.code, line`The login was not revoked, and it is still saved here. ${error.line} To forget it on this machine only, run ${commandText("logout", { local: true })}, and revoke it at ${origin}/settings.`, error.details);
      revoked = false;
    }
  }
  settings.forget(origin, tokens);
  if (tokensOf(settings, origin).size) context.ui.tell(line`Another command signed in at ${origin} meanwhile. That login stays.`);
  return { server: origin, revoked };
}

/** The name of this machine as the page shows it. The server takes no control characters. */
const machineName = () => [...hostname().replace(/\p{C}/gu, "")].slice(0, LIMITS.nameCharacters).join("").trim() || "computer";

/** Starts the program of the system with the address as one argument. No shell takes part, and nothing depends on it. */
export function openBrowser(address: string, env: Env = process.env, platform: NodeJS.Platform = process.platform, start: typeof spawn = spawn): void {
  const windows = env.SystemRoot && isAbsolute(env.SystemRoot) ? env.SystemRoot : "C:\\Windows";
  const [program, ...rest] =
    platform === "darwin" ? ["/usr/bin/open"]
    : platform === "win32" ? [join(windows, "System32", "rundll32.exe"), "url.dll,FileProtocolHandler"]
    : ["xdg-open"];
  // Without a screen xdg-open may start a browser inside this terminal
  if (platform !== "darwin" && platform !== "win32" && (inWsl() || !(env.DISPLAY || env.WAYLAND_DISPLAY))) return;
  try {
    const child = start(program, [...rest, address], { stdio: "ignore", detached: true, shell: false });
    child.on("error", () => {});
    child.unref();
  } catch { /* The address is on the screen */ }
}
const inWsl = () => {
  try {
    return /microsoft/i.test(readFileSync("/proc/version", "utf8"));
  } catch {
    return false;
  }
};
