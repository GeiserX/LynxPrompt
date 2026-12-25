import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { sessionCookieName } from "@/lib/auth-cookies";
import { getClientIP } from "@/lib/client-ip";
import { LIMITS, openZip, type FileContent } from "../../packages/core/src";
import { cookieOf, whoAsks, type Session, type Who } from "./access";
import { getMe } from "./accounts";
import { ApiError } from "./api/errors";
import { limitRate } from "./rate";
import { runtime, type Runtime } from "./runtime";

// What every page needs: who looks, and answers for a person instead of codes.
// Pages read through the service like the API does, and write through the API.

type Account = { id: string; name: string | null; email: string | null; role: "user" | "admin"; canPublish: boolean; personalCollectionId: string; createdAt: Date };
export type Visitor = { rt: Runtime; who: Who; me: Account | null; storage: { usedBytes: number; maxBytes: number } | null };

/** Only a session opens a page. A cookie that is not live counts as nobody. */
export async function visitorOf(rt: Runtime, request: { headers: Headers }): Promise<Visitor> {
  const cookie = cookieOf(request, sessionCookieName());
  const nobody = { kind: "nobody" } as const;
  const who: Who = cookie
    ? await whoAsks(rt.db, { headers: new Headers({ cookie: `${sessionCookieName()}=${cookie}` }) }).catch((error) => {
        if (error instanceof ApiError && error.code === "invalid_credential") return nobody;
        throw error;
      })
    : nobody;
  limitRate("requestsPerMinute", who.kind === "nobody" ? { address: getClientIP(request) } : { owner: `browsers ${who.userId}` });
  if (who.kind === "nobody") return { rt, who, me: null, storage: null };
  const { account, storage } = (await getMe(rt, who)) as unknown as { account: Account; storage: Visitor["storage"] };
  return { rt, who, me: account, storage };
}

/** What `src/app/error.tsx` can tell a person. Next.js hands the browser only the digest of an error. */
class PageError extends Error {
  readonly digest: string;
  constructor(code: string, seconds?: unknown) {
    super(code);
    this.digest = [code, seconds].filter(Boolean).join(" ");
  }
}

/** The common 404 for what does not exist and for what this visitor may not see. */
export async function shown<T>(work: T | Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof ApiError) {
      // What is wrong with the address of a page leads nowhere either
      if (error.code === "not_found" || error.code === "invalid_request") notFound();
      throw new PageError(error.code, error.details?.retryAfterSeconds);
    }
    if ((error as { code?: string } | null)?.code === "P2025") notFound();
    throw error;
  }
}

export const visitor = cache(async (): Promise<Visitor> => {
  const rt = await runtime().catch(() => { throw new PageError("unavailable"); });
  return shown(visitorOf(rt, { headers: await headers() }));
});

/** For pages that are nothing without an account. After the sign-in the person is back at `here`. */
export async function signedIn(here: string): Promise<Visitor & { who: Session; me: Account; storage: { usedBytes: number; maxBytes: number } }> {
  const v = await visitor();
  if (!v.me) redirect(`/signin?to=${encodeURIComponent(here)}`);
  return v as Awaited<ReturnType<typeof signedIn>>;
}

/** Every file of a zip that the server wrote. */
export const filesIn = (zip: Uint8Array, size: number): FileContent[] =>
  openZip(zip, Infinity).map((entry) => ({ path: entry.shown, executable: entry.executable, data: entry.unpack(size)! }));

export type Query = Record<string, string | string[] | undefined>;
/** One value of the address, or nothing. */
export const one = (query: Query, key: string): string | undefined => {
  const value = query[key];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** The number of a version in an address. */
export const versionIn = (query: Query, key: string): number | undefined => {
  const text = one(query, key);
  return text && /^[1-9]\d{0,8}$/.test(text) ? Number(text) : undefined;
};

/** The search words and the place in a list, as an address has them. A broken cursor starts again. */
export function page(query: Query): { q?: string; cursor?: string } {
  const [q, cursor] = [one(query, "q")?.trim(), one(query, "cursor")];
  return {
    q: q ? [...q.toWellFormed().replaceAll("\0", "")].slice(0, LIMITS.searchCharacters).join("") : undefined,
    cursor: cursor && /^[\w-]{1,2000}$/.test(cursor) ? cursor : undefined,
  };
}

export function address(path: string, query: Record<string, string | number | undefined>): string {
  const entries = Object.entries(query).filter(([, value]) => value !== undefined && value !== "").map(([key, value]) => [key, String(value)]);
  return entries.length ? `${path}?${new URLSearchParams(entries)}` : path;
}
