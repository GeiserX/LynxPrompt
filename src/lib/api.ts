import type { FileContent } from "../../packages/core/src/paths";
import { Refused } from "../../packages/core/src/refused";
import { explain, type Details } from "./problems";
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

type Ask = { json?: unknown; meta?: unknown; files?: FileContent[]; query?: Record<string, string>; /** A read link. It is judged alone, without the session of this browser. */ bearer?: string };

export async function ask(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, { json, meta, files, query, bearer }: Ask = {}): Promise<Response> {
  let body: BodyInit | undefined;
  const headers: Record<string, string> = bearer ? { Authorization: `Bearer ${bearer}` } : {};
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
  let response: Response;
  try {
    response = await fetch(`/api/v2${path}${query ? `?${new URLSearchParams(query)}` : ""}`, { method, body, headers, cache: "no-store", credentials: bearer ? "omit" : "same-origin" });
  } catch {
    throw new Refusal("offline");
  }
  if (response.ok) return response;
  const problem = await response.json().catch(() => ({}));
  throw new Refusal(problem.error ?? "internal", problem.details);
}

/** Asks the API of this server. A page writes only through here. */
export async function api<T = void>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, more?: Ask): Promise<T> {
  const response = await ask(method, path, more);
  return response.status === 204 ? (undefined as T) : response.json();
}

/** The files of an item as they are now, and the version that they are. */
export async function filesOf(itemId: string, bearer?: string): Promise<{ files: FileContent[]; version: number }> {
  const response = await ask("GET", `/items/${itemId}/archive`, { bearer });
  return { files: await openZip(new Uint8Array(await response.arrayBuffer())), version: Number(response.headers.get("X-Item-Version")) };
}
export const filesOfVersion = async (itemId: string, version: number): Promise<FileContent[]> =>
  openZip(new Uint8Array(await (await ask("GET", `/items/${itemId}/versions/${version}/archive`)).arrayBuffer()));
