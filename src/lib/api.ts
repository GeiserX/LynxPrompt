import { LIMITS } from "../../packages/core/src/limits";
import type { FileContent } from "../../packages/core/src/paths";
import { Refused } from "../../packages/core/src/refused";
import { explain, type Details } from "./problems";
import type { Listed } from "./types";
import { makeZip, openZip } from "./zip";

/** An answer that is not a success, with a text for the person. */
export class Refusal extends Error {
  constructor(readonly code: string, readonly details?: Details) {
    super(explain(code, details));
    this.name = "Refusal";
  }
}

/** The text of anything that a browser action can throw. */
export function textOf(error: unknown): string {
  if (error instanceof Refusal) return error.message;
  if (error instanceof Refused) return explain(error.code, error.details);
  console.error(error);
  return explain("");
}

/** What a page that was opened without an account says instead of an id. */
export const NOBODY = "nobody";
/** The account that this page was made for, or NOBODY. Another tab can have changed who is signed in since. */
export const pageAccount = () => (typeof document === "undefined" ? undefined : document.querySelector<HTMLElement>("[data-account]")?.dataset.account);

/** Says who is signed in now, so the person knows why nothing was sent. */
export async function otherAccount(): Promise<Refusal> {
  const now = await fetch("/api/v2/me", { cache: "no-store", signal: inTime() }).then((answer) => answer.json()).catch(() => null);
  return new Refusal("other_account", { guest: pageAccount() === NOBODY, who: now?.account?.email ?? now?.account?.name });
}

/** How long a page waits for an answer once the server must have the whole request, and then for each next part of it. */
const ANSWER_SECONDS = 60;
/** For a request without files. One with files may take as long as the server waits for it, for a slow line. */
const WAIT_SECONDS = LIMITS.jsonRequestSeconds + ANSWER_SECONDS;
/** Ends a small request, with its answer, that takes longer than that. */
export function inTime(): AbortSignal {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 1000 * WAIT_SECONDS);
  return stop.signal;
}

type Ask = { json?: unknown; meta?: unknown; files?: FileContent[]; query?: Record<string, string>; /** A read link. It is judged alone, without the session of this browser. */ bearer?: string; /** What to do when a write may have worked although no answer came. */ unclear?: string };

export async function ask(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, { json, meta, files, query, bearer, unclear }: Ask = {}): Promise<Response> {
  let body: BodyInit | undefined;
  const account = pageAccount();
  const headers: Record<string, string> = bearer ? { Authorization: `Bearer ${bearer}` } : account ? { "X-For-Account": account } : {};
  if (json !== undefined) {
    body = JSON.stringify(json);
    headers["Content-Type"] = "application/json";
  }
  if (meta !== undefined) {
    const form = new FormData();
    form.set("meta", JSON.stringify(meta));
    if (files?.length) form.set("archive", makeZip(files), "files.zip");
    body = form;
  }
  // After a write without an answer nobody here knows whether it was done
  const lost = () => new Refusal(method === "GET" ? "offline" : "unclear", { text: unclear });
  let response: Response;
  const stop = new AbortController();
  const end = () => stop.abort();
  let timer = setTimeout(end, 1000 * (meta === undefined ? WAIT_SECONDS : LIMITS.uploadSeconds + ANSWER_SECONDS));
  try {
    const answer = await fetch(`/api/v2${path}${query ? `?${new URLSearchParams(query)}` : ""}`, { method, body, headers, cache: "no-store", credentials: bearer ? "omit" : "same-origin", signal: stop.signal });
    // A large download may take long, as long as it goes on
    const bytes = await whole(answer, () => { clearTimeout(timer); timer = setTimeout(end, 1000 * ANSWER_SECONDS); }).catch((problem) => {
      // The status alone says that nothing was done
      if (answer.status >= 400 && answer.status < 500) return null;
      throw problem;
    });
    response = new Response(bytes, { status: answer.status, headers: answer.headers });
  } catch {
    throw lost();
  } finally {
    clearTimeout(timer);
  }
  if (response.ok) return response;
  const problem = await response.json().catch(() => null);
  if (response.status === 429) throw new Refusal("rate_limited", { retryAfterSeconds: problem?.details?.retryAfterSeconds || Number(response.headers.get("Retry-After")) || 5 });
  // A proxy in front has a limit of its own
  if (response.status === 413 && typeof problem?.error !== "string") throw new Refusal("request_too_large", {});
  // A page of a proxy in front, which gave up waiting
  if (typeof problem?.error !== "string") throw response.status >= 500 ? lost() : new Refusal("");
  if (problem.error === "other_account") throw await otherAccount();
  // For a guest there is nothing to sign in to again
  if (bearer && problem.error === "invalid_credential") throw new Refusal("link_gone");
  throw new Refusal(problem.error, problem.details);
}

/** The body to its end. `next` is told when the answer begins and with every part of it. Null when there is none. */
async function whole(answer: Response, next: () => void): Promise<Uint8Array<ArrayBuffer> | null> {
  next();
  if (!answer.body) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = answer.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
    next();
  }
  // A browser can give an empty body to a 204, and no answer can be made from one
  if (!size) return null;
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
}

/** Asks the API of this server. A page writes only through here. */
export async function api<T = void>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, more?: Ask): Promise<T> {
  const response = await ask(method, path, more);
  if (response.status === 204) return undefined as T;
  return response.json().catch(() => { throw new Refusal(method === "GET" ? "offline" : "unclear", { text: more?.unclear }); });
}

/** Every row of a list, page after page. `each` gets them as they come. */
export async function apiAll<T>(path: string, query: Record<string, string> = {}, more: { bearer?: string; each?: (rows: T[]) => void | Promise<void> } = {}): Promise<T[]> {
  const rows: T[] = [];
  for (let cursor: string | null = ""; cursor !== null; ) {
    const page: Listed<T> = await api("GET", path, { bearer: more.bearer, query: { ...query, limit: "100", ...(cursor ? { cursor } : {}) } });
    rows.push(...page.data);
    await more.each?.(page.data);
    cursor = page.nextCursor;
  }
  return rows;
}

/** The files of an item as they are now, and the version that they are. */
export async function filesOf(itemId: string, bearer?: string): Promise<{ files: FileContent[]; version: number }> {
  const response = await ask("GET", `/items/${itemId}/archive`, { bearer });
  return { files: await opened(response), version: Number(response.headers.get("X-Item-Version")) };
}
export const filesOfVersion = async (itemId: string, version: number): Promise<FileContent[]> => opened(await ask("GET", `/items/${itemId}/versions/${version}/archive`));

const opened = async (response: Response) => openZip(new Uint8Array(await response.arrayBuffer()));
