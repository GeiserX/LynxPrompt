import { LIMITS } from "../../../packages/core/src";
import { getClientIP } from "@/lib/client-ip";
import { checkAccount, clearedCookie, whoAsks, type Token, type Session, type Who } from "../access";
import { logError } from "../log";
import { limitRate } from "../rate";
import { runtime, type Runtime } from "../runtime";
import { ApiError, errorResponse } from "./errors";
import { read, readJson, readNoBody, readQuery, readRest, readUpload } from "./input";
import { OPERATIONS, type Operation } from "./operations";

const BASE = "/api/v2";
const ROUTES = OPERATIONS.map((operation) => {
  const keys = [...operation.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  return { operation, keys, pattern: new RegExp(`^${BASE}${operation.path.replace(/\{\w+\}/g, "([^/]+)")}$`) };
});

/** The operation of an address and method. A fixed address wins over one with a name in it, like `/items/move`. */
function find(method: string, path: string): { operation: Operation; params: Record<string, string> } {
  const routes = ROUTES.filter((r) => r.pattern.test(path));
  if (!routes.length) throw new ApiError("not_found");
  const fixed = routes.filter((r) => !r.keys.length);
  const here = fixed.length ? fixed : routes;
  const route = here.find((r) => r.operation.method === method);
  if (!route) throw new MethodError(here.map((r) => r.operation.method));
  const values = route.pattern.exec(path)!.slice(1);
  return { operation: route.operation, params: Object.fromEntries(route.keys.map((key, i) => [key, values[i]])) };
}
class MethodError extends ApiError {
  constructor(readonly allowed: string[]) {
    super("method_not_allowed");
  }
}

/** A write from a browser comes from a page of this server. A token proves itself, and a terminal sends no `Origin`. */
function checkOrigin(rt: Runtime, request: Request, operation: Operation, who: Who): void {
  if (operation.method === "GET" || (who.kind !== "session" && !operation.fromTerminal)) return;
  const origin = request.headers.get("origin");
  if (origin === rt.origin || (origin === null && operation.fromTerminal)) return;
  throw new ApiError("origin_refused");
}

/**
 * What one account may ask is counted apart for its browsers, its tokens and
 * each read link. So nobody with a token or a link can use up what the owner
 * needs to revoke it.
 */
const counted = (who: Session | Token) =>
  ({ owner: who.kind === "read_link" ? `read link ${who.id}` : `${who.kind === "session" ? "browsers" : "tokens"} ${who.userId}` });

/** The accounts whose uploads are read or worked on now. Each upload holds its whole body in memory. */
const uploads: string[] = [];

/**
 * Takes a place for an upload, and gives back what frees it. An account has few,
 * so that others have some too. A credential that cannot save never takes the
 * last one of its owner.
 */
function uploadPlace(who: Session | Token): () => void {
  const saves = who.kind === "session" || who.role === "write";
  const own = uploads.filter((userId) => userId === who.userId).length;
  if (uploads.length >= LIMITS.uploadsAtOnce || own >= (saves ? LIMITS.uploadsAtOncePerUser : 1)) throw new ApiError("rate_limited", { retryAfterSeconds: 5 });
  uploads.push(who.userId);
  return () => void uploads.splice(uploads.indexOf(who.userId), 1);
}

/** Credential, the account that is meant, `Origin`, the shape of the request, and then the service with access and all the rest. `ended` is told when the credential is not live. */
async function answer(request: Request, ended: () => void): Promise<Response> {
  const url = new URL(request.url);
  const { operation, params } = find(request.method, url.pathname);
  const rt = await runtime().catch((error) => {
    logError("not ready", error);
    throw new ApiError("unavailable");
  });

  const byAddress = () => limitRate("requestsPerMinute", { address: getClientIP(request) });
  let who: Who;
  try {
    who = await whoAsks(rt.db, request);
  } catch (error) {
    if (error instanceof ApiError) {
      // Before the count, whose answer can take the place of this one
      ended();
      byAddress();
    }
    throw error;
  }
  if (who.kind === "nobody") byAddress();
  else limitRate("requestsPerMinute", counted(who));
  checkAccount(request, who, { must: operation.method !== "GET" || operation.download === true, inAddress: operation.download });
  if (who.kind === "nobody" && !operation.anonymous) throw new ApiError("sign_in_required");
  checkOrigin(rt, request, operation, who);

  const ask = { rt, who, request, params: read(operation.params, params), query: readQuery(operation.query, url.searchParams) };
  if (!operation.body) {
    await readNoBody(request);
    return operation.run({ ...ask, body: undefined });
  }
  if (!operation.upload) return operation.run({ ...ask, body: await readJson(request, operation.body) });
  const free = uploadPlace(who as Session | Token);
  try {
    const { meta, archive } = await readUpload(request, operation.body, operation.upload);
    return await operation.run({ ...ask, body: meta, archive });
  } finally {
    free();
  }
}

function refused(error: unknown): Response {
  if (error instanceof ApiError) {
    const response = errorResponse(error);
    if (error instanceof MethodError) response.headers.set("Allow", error.allowed.join(", "));
    return response;
  }
  // Prisma's word for a row that went away while the request ran
  if ((error as { code?: string } | null)?.code === "P2025") return errorResponse(new ApiError("not_found"));
  return errorResponse(new ApiError("internal"));
}

/** Answers every request below `/api/v2`. */
export async function handle(request: Request): Promise<Response> {
  let response: Response;
  let dead = false;
  try {
    response = await answer(request, () => (dead = true));
  } catch (error) {
    response = refused(error);
    if (!(await readRest(request))) response.headers.set("Connection", "close");
    if (response.status === 500) logError(`${request.method} failed`, error);
    // The browser stops sending a cookie that is not live, and is without a credential from then on
    dead ||= error instanceof ApiError && error.code === "invalid_credential";
    if (dead && !request.headers.has("authorization")) response.headers.set("Set-Cookie", clearedCookie()["Set-Cookie"]);
  }
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
