// @vitest-environment node
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

// The saved server URL can change while a command runs (`lynxp config set-url` in
// another terminal). A login and a request stay with the server they began with.
const A = "https://a.example.org";
const B = "https://b.example.org";
const state = vi.hoisted(() => ({ apiUrl: "", next: undefined as string | undefined, saved: {} as Record<string, unknown>, users: {} as Record<string, unknown> }));

vi.mock("../../cli/src/config.js", () => {
  // `next` is what another terminal saves right after the first read
  const getApiUrl = () => {
    const url = state.apiUrl;
    if (state.next) state.apiUrl = state.next;
    return url;
  };
  return {
    getApiUrl,
    isAuthenticated: () => false,
    getToken: (url = getApiUrl()) => state.saved[url],
    setToken: (token: string, url = getApiUrl()) => void (state.saved[url] = token),
    setUser: (user: unknown, url = getApiUrl()) => void (state.users[url] = user),
  };
});
vi.mock("ora", () => ({
  default: () => {
    const s = { start: () => s, stop: () => s, succeed: () => s, fail: () => s, warn: () => s };
    return s;
  },
}));
const run = vi.hoisted(() => {
  const child = { on: () => child, unref: () => {} };
  return { spawn: () => child, exec: () => child, execFile: () => child };
});
vi.mock("child_process", () => ({ ...run, default: run }));
vi.mock("node:child_process", () => ({ ...run, default: run }));

const LOGIN = "../../cli/src/commands/login";
const API = "../../cli/src/api";
let loginCommand: () => Promise<void>;
let api: { getUser(): Promise<unknown> };
beforeAll(async () => {
  ({ loginCommand } = await import(/* @vite-ignore */ LOGIN));
  ({ api } = await import(/* @vite-ignore */ API));
});

let calls: Array<{ url: string; headers: Record<string, string> }>;
const user = { id: "u", email: "u@example.org", name: null };
beforeEach(() => {
  Object.assign(state, { apiUrl: A, next: undefined, saved: {}, users: {} });
  calls = [];
  vi.stubGlobal("setTimeout", (f: () => void) => void queueMicrotask(f));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, headers: init.headers as Record<string, string> });
      const origin = new URL(url).origin;
      const body = url.includes("/init")
        ? { session_id: "s1", auth_url: `${origin}/auth/signin?cli_session=s1` }
        : { status: "completed", token: `lp_of_${origin}`, user };
      return { ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify(body) } as Response;
    })
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a server URL that changes while a command runs", () => {
  it("does not move a login to the other server", async () => {
    state.next = B;
    await loginCommand();
    expect(calls.map((c) => new URL(c.url).origin)).toEqual([A, A]);
    expect(state.saved).toEqual({ [A]: `lp_of_${A}` });
    expect(state.users).toEqual({ [A]: user });
  });

  it("does not send one server's token to the other", async () => {
    state.saved = { [A]: "lp_a", [B]: "lp_b" };
    state.next = B;
    await api.getUser();
    await api.getUser();
    expect(calls.map((c) => [new URL(c.url).origin, c.headers.Authorization])).toEqual([
      [A, "Bearer lp_a"],
      [B, "Bearer lp_b"],
    ]);
  });
});
