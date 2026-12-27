import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import type { NextAuthOptions } from "next-auth";
import type { Adapter, AdapterAccount, AdapterUser } from "next-auth/adapters";
import EmailProvider from "next-auth/providers/email";
import GitHubProvider, { type GithubProfile } from "next-auth/providers/github";
import GoogleProvider, { type GoogleProfile } from "next-auth/providers/google";
import type { Provider } from "next-auth/providers/index";
import { Prisma, type User } from "@/generated/prisma/client";
import { SESSION_MAX_AGE_SECONDS } from "@/lib/auth-cookies";
import { getClientIP } from "@/lib/client-ip";
import { safeCallbackUrl } from "@/lib/safe-callback-url";
import { LIMITS } from "../../packages/core/src";
import { checkAccount, sha256, whoAsks } from "./access";
import { signupIsOpen } from "./admin";
import { ApiError, errorResponse } from "./api/errors";
import { readBody } from "./api/input";
import { later, laterInSql, newId } from "./change";
import { logError } from "./log";
import { takeOne } from "./rate";
import type { Runtime } from "./runtime";
import { sendSignInMail } from "./sign-in-mail";

// The sign-in: a link by mail, GitHub or Google. Auth.js runs the steps under
// /api/auth/. What it stores and whom it lets in is decided here.

/** Where a mail link leads. Its form sends `token`, `email` and `callbackUrl` on: opening the link signs nobody in. */
export const CONFIRM_PAGE = "/signin/confirm";
export const signInPage = (rt: Runtime, error: string) => `${rt.origin}/signin?error=${error}`;

const shown = (user: User): AdapterUser => ({ id: user.id, name: user.name, email: user.email ?? "", emailVerified: user.emailVerified });
/** A row that is not there is an answer, no failure. */
const orNull = <T>(work: Promise<T>): Promise<T | null> =>
  work.catch((error) => {
    if (error?.code === "P2025") return null;
    throw error;
  });

/**
 * Keeps sessions and mail links only as hashes, and no token of a provider.
 * `verificationToken.token` comes here hashed with the secret already.
 */
function adapter(rt: Runtime, comesBack: boolean): Adapter {
  const { db, signIn } = rt;
  return {
    async createUser({ name, email }: Omit<AdapterUser, "id">) {
      // Both kinds of sign-in come here only with an address that was verified
      const now = new Date();
      const id = newId();
      const made = db.$transaction(async (tx) => {
        if (!(await signupIsOpen(rt, tx))) throw new Error("sign-up is closed");
        const personal = { id: newId(), name: "Personal", isPersonal: true, createdAt: now, updatedAt: now };
        return tx.user.create({ data: { id, name: cleanName(name), email, emailVerified: now, createdAt: now, updatedAt: now, collections: { create: personal } } });
      });
      return shown(
        await made.catch(async (error) => {
          // Another sign-in of this address made the account a moment before, so this one is for the same account
          const same = error?.code === "P2002" ? await db.user.findUnique({ where: { email } }) : null;
          if (!same?.emailVerified) throw error;
          return same;
        })
      );
    },
    getUser: async (id) => mapped(await db.user.findUnique({ where: { id } })),
    getUserByEmail: async (email) => mapped(await db.user.findUnique({ where: { email } })),
    getUserByAccount: async ({ provider, providerAccountId }) =>
      mapped((await db.account.findUnique({ where: { provider_providerAccountId: { provider, providerAccountId } }, include: { user: true } }))?.user),
    /** Auth.js asks for this only after a mail link: the address is verified. */
    async updateUser({ id }) {
      const user = await db.user.findUniqueOrThrow({ where: { id } });
      if (user.emailVerified) return shown(user);
      return shown(await db.user.update({ where: { id }, data: { emailVerified: new Date(), updatedAt: later(user.updatedAt) } }));
    },
    async linkAccount({ userId, type, provider, providerAccountId }: AdapterAccount) {
      await db.account.create({ data: { id: newId(), userId, type, provider, providerAccountId } });
    },
    /** Every sign-in ends here, so this is also where its date and what it agreed to are kept. */
    async createSession({ sessionToken, userId, expires }) {
      const now = new Date();
      // The date stays when the account agreed to this version before
      const agreed = (what: "terms" | "privacy", version: string | undefined) => {
        const [accepted, known] = [Prisma.raw(`"${what}AcceptedAt"`), Prisma.raw(`"${what}Version"`)];
        return version ? Prisma.sql`, ${accepted} = CASE WHEN ${known} = ${version} THEN ${accepted} ELSE ${now} END, ${known} = ${version}` : Prisma.empty;
      };
      await db.$transaction([
        db.session.create({ data: { id: newId(), userId, tokenHash: sha256(sessionToken), expires, createdAt: now } }),
        db.$executeRaw`UPDATE "User" SET "lastLoginAt" = ${now}, "updatedAt" = ${laterInSql(now)}${agreed("terms", signIn.termsVersion)}${agreed("privacy", signIn.privacyVersion)} WHERE "id" = ${userId}`,
      ]);
      return { sessionToken, userId, expires };
    },
    /**
     * Auth.js would link a provider to the account of a session that it finds
     * here on the way back. Which account a sign-in is for is decided by the
     * provider and the address alone, so then there is none.
     */
    async getSessionAndUser(sessionToken) {
      if (comesBack) return null;
      const row = await db.session.findUnique({ where: { tokenHash: sha256(sessionToken) }, include: { user: true } });
      return row && row.expires > new Date() ? { session: { sessionToken, userId: row.userId, expires: row.expires }, user: shown(row.user) } : null;
    },
    async updateSession({ sessionToken, expires }) {
      const row = await orNull(db.session.update({ where: { tokenHash: sha256(sessionToken) }, data: { expires } }));
      return row && { sessionToken, userId: row.userId, expires: row.expires };
    },
    async deleteSession(sessionToken) {
      await db.session.deleteMany({ where: { tokenHash: sha256(sessionToken) } });
    },
    async createVerificationToken({ identifier, token, expires }) {
      await db.verificationToken.create({ data: { identifier, tokenHash: token, expires } });
      return { identifier, token, expires };
    },
    /** One statement, so a link works for one request only. */
    async useVerificationToken({ identifier, token }) {
      const row = await orNull(db.verificationToken.delete({ where: { identifier_tokenHash: { identifier, tokenHash: token } } }));
      return row && { identifier, token, expires: row.expires };
    },
  };
}
const mapped = (user: User | null | undefined) => (user ? shown(user) : null);

/** The name that a provider gives, as far as an account may have it. */
function cleanName(name: string | null | undefined): string | null {
  const clean = [...(name ?? "").toWellFormed().replace(/\p{Cc}/gu, " ").trim()].slice(0, LIMITS.nameCharacters).join("").trim();
  return clean || null;
}

// ---- providers. `email` is the address that the provider has verified, or null.

type GithubMail = { email: string; primary: boolean; verified: boolean };

const github = (client: { clientId: string; clientSecret: string }) =>
  GitHubProvider<GithubProfile>({
    ...client,
    userinfo: {
      url: "https://api.github.com/user",
      async request({ tokens, provider }) {
        const at = (provider.userinfo as { url: string }).url;
        const get = async (url: string) => {
          const answer = await fetch(url, { headers: { Authorization: `Bearer ${tokens.access_token}`, Accept: "application/vnd.github+json" } });
          if (!answer.ok) throw new Error("GitHub gave no answer");
          return answer.json();
        };
        // The address in the profile can be any that the person shows. Only this list says which one is verified.
        const [profile, mails] = await Promise.all([get(at), get(`${at}/emails`) as Promise<GithubMail[]>]);
        return { ...profile, email: mails.find((m) => m.primary && m.verified)?.email ?? null };
      },
    },
    profile: ({ id, name, login, email }) => ({ id: String(id), name: name ?? login, email, username: login }),
  });

const google = (client: { clientId: string; clientSecret: string }) =>
  GoogleProvider<GoogleProfile>({
    ...client,
    profile: ({ sub, name, email, email_verified }) => ({ id: sub, name, email: email_verified === true ? email : null }),
  });

function providers(rt: Runtime): Provider[] {
  const { mail, github: hub, google: goog } = rt.signIn;
  const list: Provider[] = [];
  if (mail) {
    list.push(
      EmailProvider({
        server: mail.server, from: mail.from, maxAge: LIMITS.mailLinkMinutes * 60,
        sendVerificationRequest: async ({ identifier, url }) => {
          const known = (await rt.db.user.count({ where: { email: identifier } })) > 0;
          const link = `${rt.origin}${CONFIRM_PAGE}${new URL(url).search}`;
          await sendSignInMail(mail, rt.origin, identifier, known || (await signupIsOpen(rt, rt.db)) ? link : null);
        },
      })
    );
  }
  // Linking by address is safe because of `refusal` below: both sides have to be verified
  if (hub) list.push({ ...github(hub), allowDangerousEmailAccountLinking: true });
  if (goog) list.push({ ...google(goog), allowDangerousEmailAccountLinking: true });
  return list;
}

type Step = { user: { email?: string | null }; account: { type: string; provider: string; providerAccountId: string } | null; email?: { verificationRequest?: boolean } };

/** Why this step may not go on, or null. Runs before anything is written. */
async function refusal(rt: Runtime, { user, account, email }: Step): Promise<string | null> {
  if (email?.verificationRequest) {
    return takeOne("mailLinksPerAddress", { owner: user.email! }, LIMITS.mailLinkMinutes * 60) === null ? null : "EmailThrottled";
  }
  if (account?.type === "oauth") {
    const { provider, providerAccountId } = account;
    // Who has linked this account signs in with it, whatever became of the address
    if (await rt.db.account.count({ where: { provider, providerAccountId } })) return null;
    if (!user.email) return "AddressNotVerified";
  }
  const known = await rt.db.user.findUnique({ where: { email: user.email! }, select: { emailVerified: true } });
  if (!known) return (await signupIsOpen(rt, rt.db)) ? null : "SignupClosed";
  // Somebody else may have entered this address without owning it
  return account?.type === "oauth" && !known.emailVerified ? "OAuthAccountNotLinked" : null;
}

/** `comesBack` is for a request that comes back from a provider or a mail. */
export function signInOptions(rt: Runtime, comesBack = false): NextAuthOptions {
  // Auth.js reads its own address from here only
  process.env.NEXTAUTH_URL ||= rt.origin;
  const failed = (code: string, details: unknown) => logError(`sign-in ${code}`, details instanceof Error ? details : ((details as { error?: unknown } | null)?.error ?? details));
  return {
    secret: rt.signIn.secret,
    adapter: adapter(rt, comesBack),
    providers: providers(rt),
    pages: { signIn: "/signin", signOut: "/settings", error: "/signin", verifyRequest: "/signin?sent=1" },
    session: { strategy: "database", maxAge: SESSION_MAX_AGE_SECONDS, generateSessionToken: () => randomBytes(32).toString("hex") },
    callbacks: {
      // The rule of Auth.js itself fails on an address that is none
      redirect: ({ url }) => rt.origin + safeCallbackUrl(url, rt.origin),
      async signIn(step) {
        try {
          const why = await refusal(rt, step as Step);
          return why === null || signInPage(rt, why);
        } catch (error) {
          // Auth.js would put the message of the error into the address
          logError("sign-in", error);
          return signInPage(rt, "Failed");
        }
      },
    },
    events: {
      async linkAccount({ account: { provider, providerAccountId }, profile }) {
        const { email, username } = profile as { email?: string | null; username?: string };
        await rt.db.account.update({ where: { provider_providerAccountId: { provider, providerAccountId } }, data: { providerEmail: email ?? null, providerUsername: username ?? null } });
      },
    },
    // Its own logger prints addresses and answers of the providers
    logger: { error: failed, warn: (code) => logError(`sign-in ${code}`), debug: () => {} },
  };
}

/**
 * What stands before Auth.js: the limits on the steps that cost something, the
 * check for a person, and the form of the confirm page. Gives an answer when the
 * step may not run, and otherwise the request and the options for Auth.js.
 */
export async function takeStep(rt: Runtime, request: NextRequest): Promise<Response | [NextRequest, NextAuthOptions]> {
  const [action, provider] = new URL(request.url).pathname.replace("/api/auth/", "").split("/");
  const comesBack = action === "callback";
  const asks = action === "signin" && request.method === "POST";
  if (comesBack || asks) {
    const back = (error: string, status: number) =>
      asks ? Response.json({ url: signInPage(rt, error) }, { status }) : new Response(null, { status: 302, headers: { Location: signInPage(rt, error) } });
    if (takeOne("signInsPerMinute", { address: getClientIP(request) }) !== null) return back("TooManyTries", 429);
    // Here and not on an address of its own: whoever asks for the mail has to pass it
    const secret = rt.signIn.turnstileSecret;
    if (asks && secret && provider === "email" && !(await isPerson(secret, request))) return back("TurnstileFailed", 403);
    if (comesBack && provider === "email") {
      const confirmed = await fromConfirmPage(rt, request);
      if (!confirmed) return back("Verification", 403);
      request = confirmed;
    }
  }
  // The page of one account signs no other one out. A session that has ended already may end once more
  if (action === "signout") {
    // Auth.js ends the session of the cookie and knows no other credential
    const headers = new Headers(request.headers);
    headers.delete("authorization");
    try {
      checkAccount(request, await whoAsks(rt.db, { headers }), { must: request.method !== "GET" });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.code !== "invalid_credential") return errorResponse(error);
    }
  }
  return [request, signInOptions(rt, comesBack)];
}

/** The form of the confirm page as Auth.js wants it, with token and address in the query. Null for every other request. */
async function fromConfirmPage(rt: Runtime, request: NextRequest): Promise<NextRequest | null> {
  if (request.method !== "POST" || request.headers.get("origin") !== rt.origin) return null;
  const body = await readBody(request).then((bytes) => bytes.toString("utf8"), () => "");
  const form = new URLSearchParams(body);
  const [token, email] = [form.get("token"), form.get("email")];
  if (!token || !email) return null;
  const url = new URL(request.url);
  url.search = new URLSearchParams({ token, email }).toString();
  return new NextRequest(url, { method: "POST", headers: request.headers, body });
}

/** Asks Turnstile about the `turnstileToken` that came with the form. */
async function isPerson(secret: string, request: Request): Promise<boolean> {
  try {
    const text = (await readBody(request.clone())).toString("utf8");
    const json = request.headers.get("content-type")?.includes("application/json");
    const token = json ? JSON.parse(text).turnstileToken : new URLSearchParams(text).get("turnstileToken");
    if (typeof token !== "string" || !token) return false;
    const answer = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: new URLSearchParams({ secret, response: token }) });
    return (await answer.json()).success === true;
  } catch (error) {
    logError("sign-in Turnstile", error);
    return false;
  }
}
