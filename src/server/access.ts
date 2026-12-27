import { createHash } from "node:crypto";
import spec from "../../spec/access.json";
import type { TokenScope, UserRole, Visibility } from "@/generated/prisma/enums";
import { secureCookiesEnabled, sessionCookieName } from "@/lib/auth-cookies";
import { ApiError, invalid } from "./api/errors";
import type { Db } from "./runtime";

// Who asks, and what they may do. spec/access.json is the table, and it decides
// here and nowhere else.

export type Action = keyof typeof spec.actions;
type Actor = keyof typeof spec.actors;

export type Session = { kind: "session"; id: string; userId: string; admin: boolean };
export type Token = { kind: "token" | "read_link"; id: string; userId: string; role: "read" | "write" | "read_link"; scope: TokenScope; collectionId: string | null };
export type Who = Session | Token | { kind: "nobody" };

/** The collection that an action is about. `canPublish` is the switch of its owner. */
export type Place = { id: string; userId: string; visibility: Visibility; canPublish: boolean };

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export function cookieOf(request: { headers: Headers }, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

export const clearedCookie = () => ({
  "Set-Cookie": `${sessionCookieName()}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secureCookiesEnabled() ? "; Secure" : ""}`,
});

export async function findSession(db: Db, cookie: string): Promise<Session | null> {
  const row = await db.session.findUnique({ where: { tokenHash: sha256(cookie) }, include: { user: { select: { role: true } } } });
  return row && row.expires > new Date() ? { kind: "session", id: row.id, userId: row.userId, admin: isAdmin(row.user.role) } : null;
}
const isAdmin = (role: UserRole) => role === "admin";

/** A token of a CLI login works only after the terminal has collected it. */
async function findToken(db: Db, secret: string): Promise<Token | null> {
  const row = await db.apiToken.findFirst({
    where: { tokenHash: sha256(secret), revokedAt: null, expiresAt: { gt: new Date() }, cliSessions: { none: { status: "approved" } } },
  });
  if (!row) return null;
  const minuteAgo = new Date(Date.now() - 60_000);
  if (!row.lastUsedAt || row.lastUsedAt < minuteAgo) {
    await db.apiToken.updateMany({ where: { id: row.id, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: minuteAgo } }] }, data: { lastUsedAt: new Date() } });
  }
  const { id, userId, role, scope, collectionId } = row;
  return { kind: role === "read_link" ? "read_link" : "token", id, userId, role, scope, collectionId };
}

/** An `Authorization` header is judged alone. What was sent and is not live gives 401, never public access. */
export async function whoAsks(db: Db, request: { headers: Headers }): Promise<Who> {
  const header = request.headers.get("authorization");
  if (header !== null) {
    const secret = /^bearer +(\S+)$/i.exec(header)?.[1];
    const token = secret ? await findToken(db, secret) : null;
    if (!token) throw new ApiError("invalid_credential");
    return token;
  }
  const cookie = cookieOf(request, sessionCookieName());
  if (!cookie) return { kind: "nobody" };
  const session = await findSession(db, cookie);
  if (!session) throw new ApiError("invalid_credential");
  return session;
}

/**
 * A page says which account it was made for, or `nobody`. A browser has one
 * session for all its tabs, so another person can be signed in by the time the
 * page asks. A download is a plain link, which has no header, so it says it in
 * its address. `must` is for what a session may not do without saying it.
 */
export function checkAccount(request: { headers: Headers; url: string }, who: Who, { must, inAddress = false }: { must: boolean; inAddress?: boolean }): void {
  const named = [request.headers.get("x-for-account"), inAddress ? new URL(request.url).searchParams.get("forAccount") : null].filter((name) => name !== null);
  if (must && who.kind === "session" && !named.length) throw invalid({ field: inAddress ? "forAccount" : "X-For-Account", reason: "missing" });
  for (const meant of named) {
    if (meant === "nobody" ? who.kind === "nobody" : isMine(who, meant)) continue;
    throw new ApiError(who.kind === "nobody" ? "invalid_credential" : "other_account");
  }
}

/** Behind every lock that a change waits for: whether the session or token was ended or ran out meanwhile. */
export async function stillLive(db: Db, who: Who): Promise<void> {
  if (who.kind === "nobody") return;
  const now = new Date();
  const live =
    who.kind === "session"
      ? await db.session.count({ where: { id: who.id, expires: { gt: now } } })
      : await db.apiToken.count({ where: { id: who.id, revokedAt: null, expiresAt: { gt: now } } });
  if (!live) throw new ApiError("invalid_credential");
}

function actorFor(who: Who, action: Action, ownerId: string, collectionId: string | null): Actor {
  if (who.kind === "nobody") return "anonymous";
  const mine = who.userId === ownerId;
  if (who.kind === "session") {
    if (who.admin && (action.startsWith("admin.") || !mine)) return "admin";
    return mine ? "owner" : "stranger";
  }
  const covers = mine && (collectionId === null || who.scope === "all" || who.collectionId === collectionId);
  const role = ({ read: "read_token", write: "write_token", read_link: "read_link" } as const)[who.role];
  return covers ? role : `${role}_outside`;
}

/** For others, a collection is public only while its owner may publish. For every change, the mark alone counts. */
export const seenPublic = (place: Place) => place.visibility === "public" && place.canPublish;

type Cells = Partial<Record<"any" | Visibility, Record<Actor, string>>>;

/** `place` is the collection, or nothing for an action on the own account. */
export function may(who: Who, action: Action, place?: Place): boolean {
  const cells: Cells = spec.actions[action];
  const actor = actorFor(who, action, place?.userId ?? (who.kind === "nobody" ? "" : who.userId), place?.id ?? null);
  if (cells.any) return cells.any[actor] === "allow";
  const asPublic = spec.readsPublic.includes(action) ? seenPublic(place!) : place!.visibility === "public";
  return cells[asPublic ? "public" : "private"]![actor] === "allow";
}

/** Refuses like for a thing that does not exist. After that, `publishing_off` for what would show files to everyone. */
export function need(who: Who, action: Action, place?: Place): void {
  if (!may(who, action, place)) throw new ApiError("not_found");
  const opens = action === "collection.publish" || place?.visibility === "public";
  if (spec.makesPublic.includes(action) && opens && !place!.canPublish) throw new ApiError("publishing_off");
}

/** Whether a thing belongs to the account of the session or token. A read link says no. */
export const isMine = (who: Who, userId: string) => (who.kind === "session" || who.kind === "token") && who.userId === userId;

/** The account that asks. */
export function ownId(who: Who): string {
  if (who.kind === "nobody") throw new ApiError("sign_in_required");
  return who.userId;
}
