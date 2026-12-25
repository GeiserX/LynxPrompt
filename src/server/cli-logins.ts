import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import type { CliSession } from "@/generated/prisma/client";
import { LIMITS } from "../../packages/core/src";
import { need, ownId, stillLive, type Who } from "./access";
import { ApiError, type Field } from "./api/errors";
import { change, look, newId } from "./change";
import type { Db, Runtime } from "./runtime";
import { cliCodeHash, cliCodeMatches, open, seal } from "./sealing";
import { checkNewToken, endExpiredLogins, insertToken, showToken, type NewToken } from "./tokens";

// The CLI login: spec/changes.json has every state by everything that can
// happen to it. Each change of state is one conditional update of the row, or
// stands behind its lock.

/** 32 letters and digits that nobody mixes up. */
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const minutes = (count: number) => count * 60_000;

/** Why a login is closed, or null while it is pending or approved. */
function closedBecause(login: CliSession): "denied" | "collected" | "too_many_tries" | "expired" | null {
  if (login.status === "denied" || login.status === "collected") return login.status;
  if (login.wrongTries >= LIMITS.cliCodeWrongTries) return "too_many_tries";
  return login.expiresAt <= new Date() ? "expired" : null;
}
const closed = (reason: string) => new ApiError("login_closed", { reason });

export type StartLogin = { codeChallenge: string; machine: string; role: "read" | "write"; scope: "all" | "collection"; collectionId?: string; expiresInDays: number };

export async function startCliLogin(rt: Runtime, who: Who, address: string, wanted: StartLogin) {
  need(who, "cli.start");
  const id = newId();
  const code = Array.from({ length: LIMITS.cliCodeCharacters }, () => LETTERS[randomInt(LETTERS.length)]).join("");
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + minutes(LIMITS.cliLoginMinutes));
  await rt.db.cliSession.create({
    data: {
      id, codeHash: cliCodeHash(rt.keys.current, id, code), codeChallenge: wanted.codeChallenge, machine: wanted.machine, address,
      requestedRole: wanted.role, requestedScope: wanted.scope, requestedCollectionId: wanted.collectionId, requestedDays: wanted.expiresInDays, createdAt, expiresAt,
    },
  });
  return { loginId: id, code, expiresAt, intervalSeconds: LIMITS.cliPollSeconds };
}

/** Makes everyone who changes this login wait. What runs out by time is compared after this. */
const lockLogin = (db: Db, id: string) => db.$queryRaw`SELECT 1 FROM "CliSession" WHERE "id" = ${id} FOR UPDATE`;

/** After somebody decided, the login exists for that account only. */
function visibleTo(login: CliSession | null, userId: string): CliSession {
  if (!login || (login.userId !== null && login.userId !== userId)) throw new ApiError("not_found");
  return login;
}

export async function getCliLogin(rt: Runtime, who: Who, id: string) {
  need(who, "cli.decide");
  const login = visibleTo(await look(rt, who, (db) => db.cliSession.findUnique({ where: { id } })), ownId(who));
  const reason = closedBecause(login);
  if (reason) throw closed(reason);
  return {
    machine: login.machine, address: login.address, role: login.requestedRole, scope: login.requestedScope, collectionId: login.requestedCollectionId,
    expiresInDays: login.requestedDays, status: login.status, expiresAt: login.expiresAt,
  };
}

function widened(login: CliSession, asked: Approval): Field[] {
  const fields = [
    login.requestedRole === "read" && asked.role === "write" ? "role" : null,
    login.requestedScope === "collection" && asked.scope === "all" ? "scope" : null,
    login.requestedScope === "collection" && asked.scope === "collection" && asked.collectionId !== login.requestedCollectionId ? "collectionId" : null,
    asked.expiresInDays > login.requestedDays ? "expiresInDays" : null,
  ];
  return fields.flatMap((field) => (field ? [{ field, reason: "value" as const }] : []));
}

export type Approval = Omit<NewToken, "name" | "role"> & { code: string; name?: string; role: "read" | "write" };

export async function approveCliLogin(rt: Runtime, who: Who, id: string, asked: Approval): Promise<void> {
  need(who, "cli.decide");
  const userId = ownId(who);
  // A wrong try has to be stored, so the transaction gives the error back instead of throwing it
  const refused = await change(rt, who, userId, { bytes: false }, async (db): Promise<ApiError | null> => {
    // Parallel tries wait for each other, so none is compared for free
    await lockLogin(db, id);
    await stillLive(db, who);
    const login = visibleTo(await db.cliSession.findUnique({ where: { id } }), userId);
    const reason = closedBecause(login);
    if (reason) throw closed(reason);
    if (login.status !== "pending") throw closed(login.status);
    const fields = widened(login, asked);
    if (fields.length) throw new ApiError("scope_widened", { fields });
    await checkNewToken(db, userId, asked);

    if (!cliCodeMatches(rt.keys, id, asked.code, login.codeHash)) {
      const { wrongTries } = await db.cliSession.update({ where: { id }, data: { wrongTries: { increment: 1 } } });
      const triesLeft = LIMITS.cliCodeWrongTries - wrongTries;
      return triesLeft > 0 ? new ApiError("wrong_code", { triesLeft }) : closed("too_many_tries");
    }
    const { token, secret } = await insertToken(db, userId, { ...asked, name: asked.name ?? login.machine });
    const sealed = new Uint8Array(seal(rt.keys, "CliSession.token", id, secret));
    await db.cliSession.update({ where: { id }, data: { status: "approved", userId, apiTokenId: token.id, token: sealed } });
    return null;
  });
  if (refused) throw refused;
}

export async function denyCliLogin(rt: Runtime, who: Who, id: string): Promise<void> {
  need(who, "cli.decide");
  const userId = ownId(who);
  await change(rt, who, userId, { bytes: false }, async (db) => {
    await lockLogin(db, id);
    await stillLive(db, who);
    const { count } = await db.cliSession.updateMany({
      where: { id, status: "pending", wrongTries: { lt: LIMITS.cliCodeWrongTries }, expiresAt: { gt: new Date() } },
      data: { status: "denied", userId },
    });
    if (count) return;
    const login = visibleTo(await db.cliSession.findUnique({ where: { id } }), userId);
    throw closed(closedBecause(login) ?? login.status);
  });
}

const matches = (challenge: string, verifier: string) => {
  const [a, b] = [Buffer.from(challenge), Buffer.from(createHash("sha256").update(verifier).digest("base64url"))];
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Null while nobody has decided. */
export async function collectCliLogin(rt: Runtime, who: Who, id: string, verifier: string) {
  need(who, "cli.collect");
  const login = await rt.db.cliSession.findUnique({ where: { id }, include: { apiToken: true } });
  // Before anything about the state: without the verifier nobody learns what became of a login
  if (!login || !matches(login.codeChallenge, verifier)) throw new ApiError("not_found");
  const reason = closedBecause(login);
  if (reason) {
    await endExpiredLogins(rt.db);
    throw closed(reason);
  }
  if (login.status === "pending") return { pending: { status: "pending", expiresAt: login.expiresAt } };
  const secret = await rt.db.$transaction(async (db) => {
    await lockLogin(db, id);
    const { count } = await db.cliSession.updateMany({
      where: { id, status: "approved", token: { not: null }, expiresAt: { gt: new Date() } },
      data: { status: "collected", token: null },
    });
    // Opened before the commit: when it fails, the login stays approved, and time ends it with its token
    return count ? open(rt.keys, "CliSession.token", id, login.token!).toString("utf8") : null;
  });
  if (secret === null) {
    const now = await rt.db.cliSession.findUnique({ where: { id } });
    if (!now) throw new ApiError("not_found");
    throw closed(closedBecause(now) ?? "expired");
  }
  return { token: showToken(login.apiToken!), secret };
}

/** Rows that time has ended: logins, sessions and mail links. */
export async function tidyUp(db: Db): Promise<void> {
  await endExpiredLogins(db);
  const now = new Date();
  await db.cliSession.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - minutes(LIMITS.cliLoginMinutes)) } } });
  await db.session.deleteMany({ where: { expires: { lt: now } } });
  await db.verificationToken.deleteMany({ where: { expires: { lt: now } } });
}
