import "fake-indexeddb/auto";
import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import { vi } from "vitest";

// Several tabs of one browser in one test: each has its own modules, session
// storage and address. IndexedDB, the messages between tabs and the cookie are
// the same for all of them.

type Tab = { storage: Record<string, string>; location: Record<string, unknown> };
const here = new AsyncLocalStorage<Tab>();

const storage = (from: Record<string, string> = {}): Record<string, string> =>
  Object.assign(Object.create({
    getItem(this: Record<string, string>, key: string) { return Object.hasOwn(this, key) ? this[key] : null; },
    setItem(this: Record<string, string>, key: string, value: string) { this[key] = String(value); },
    removeItem(this: Record<string, string>, key: string) { delete this[key]; },
  }), from);

/** What tabs tell each other, in the order in which they did. */
export const told: string[] = [];
const channels = new Set<Channel>();
class Channel {
  private hear: ((event: { data: unknown }) => void)[] = [];
  constructor() { channels.add(this); }
  addEventListener(_: string, hear: (event: { data: unknown }) => void) { this.hear.push(AsyncResource.bind(hear)); }
  postMessage(data: string) {
    told.push(data);
    for (const other of channels) if (other !== this) for (const hear of other.hear) setImmediate(() => hear({ data }));
  }
}

/** The server behind the browser. `lost`: it does the work, and its answer does not arrive. `down`: it is not reached. `silent`: it never answers. */
export const server = { signedIn: null as string | null, lost: new Set<string>(), down: new Set<string>(), silent: new Set<string>(), asked: [] as string[], before: async (_: string): Promise<void> => {} };
async function answer(address: string, { method = "GET", headers = {}, signal }: { method?: string; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<Response> {
  server.asked.push(`${method} ${address}`);
  if (server.down.has(address)) throw new TypeError("no network");
  if (server.silent.has(address)) return new Promise((_, fail) => signal?.addEventListener("abort", () => fail(signal.reason)));
  const [account, now] = [headers["X-For-Account"], server.signedIn];
  const reply = ((): Response => {
    if (address === "/api/auth/csrf") return Response.json({ csrfToken: "t" });
    if (address === "/api/auth/session") return Response.json(now ? { user: { email: `${now}@example.com` } } : {});
    if (address.startsWith("/api/auth/signin/")) return Response.json({ url: `/provider/${address.split("/").pop()}` });
    if (now && account && account !== now) return Response.json({ error: "other_account" }, { status: 409 });
    if (now && !account && method !== "GET") return Response.json({ error: "invalid_request", details: { fields: [{ field: "X-For-Account", reason: "missing" }] } }, { status: 400 });
    if (address === "/api/auth/signout") { server.signedIn = null; return Response.json({ url: "/" }); }
    if (!now) return Response.json({ error: "invalid_credential" }, { status: 401 });
    if (method !== "GET") { server.signedIn = null; return new Response(null, { status: 204 }); }
    return Response.json({ account: { email: `${now}@example.com` } });
  })();
  await server.before(address);
  if (server.lost.has(address)) throw new TypeError("no answer");
  return reply;
}

export async function newBrowser(): Promise<void> {
  const { indexedDB } = globalThis;
  await new Promise((done) => { indexedDB.deleteDatabase("lynxprompt-drafts").onsuccess = done; });
  told.length = 0;
  channels.clear();
  Object.assign(server, { signedIn: null, lost: new Set(), down: new Set(), silent: new Set(), asked: [], before: async () => {} });
  vi.stubGlobal("BroadcastChannel", Channel);
  vi.stubGlobal("fetch", answer);
  for (const [name, own] of [["sessionStorage", "storage"], ["location", "location"]] as const) {
    vi.stubGlobal(name, undefined);
    Object.defineProperty(globalThis, name, { configurable: true, get: () => { const tab = here.getStore(); if (!tab) throw new Error(`${name} outside of a tab`); return tab[own]; } });
  }
}

/** Opens `address`. `from` is the session storage that a reload, or a doubled tab, starts with. */
export async function openTab(address = "/library", from: Record<string, string> = {}) {
  const { origin, pathname, search } = new URL(address, "https://example.com");
  const own: Tab = { storage: storage(from), location: { origin, pathname, search, assign: vi.fn(), reload: vi.fn() } };
  const on = <R>(work: () => R): R => here.run(own, work);
  vi.resetModules();
  const [drafts, auth, hook] = await on(() => Promise.all([import("@/lib/drafts"), import("@/lib/auth-client"), import("@/lib/use-draft")]));
  return { ...own, on, drafts, auth, hook };
}

/** The raw rows of the store, without the turn: it is another one each time. */
export function rows(change?: (store: IDBObjectStore) => void): Promise<Record<string, unknown>> {
  return new Promise((done, failed) => {
    const request = indexedDB.open("lynxprompt-drafts", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("drafts");
    request.onsuccess = () => {
      const transaction = request.result.transaction("drafts", "readwrite");
      const store = transaction.objectStore("drafts");
      change?.(store);
      const [keys, values] = [store.getAllKeys(), store.getAll()];
      transaction.oncomplete = () => { request.result.close(); done(Object.fromEntries(keys.result.map((key, i) => [String(key), values.result[i]]).filter(([key]) => key !== "turn"))); };
      transaction.onerror = () => failed(transaction.error);
    };
  });
}
const { setTimeout: wait } = globalThis;
/** Long enough for everything that tabs told each other so far, also while a test holds the clock. It counts turns and not time, because a slow machine gets less done in the same time. */
export async function settled(): Promise<void> {
  for (let turn = 0; turn < 30; turn++) await new Promise((done) => wait(done, 1));
}
