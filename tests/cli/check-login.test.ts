// @vitest-environment node
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, vi, afterEach } from "vitest";

// api.checkLogin, used by `lynxp config set-url` and `reset-url` to ask the
// instance whether the token saved for it still works. fetch is stubbed.
const server = vi.hoisted(() => ({ url: "https://prompts.example.org" }));
vi.mock("../../cli/src/config.js", () => ({
  getToken: () => "lp_saved",
  getApiUrl: () => server.url,
}));

// Non-literal path so the root tsc does not type-check cli/
const API = "../../cli/src/api";
type CheckResult = { ok: true; email: string } | { ok: false; rejected: boolean; reason: string };
async function checkLogin(): Promise<CheckResult> {
  const { api } = await import(/* @vite-ignore */ API);
  return api.checkLogin();
}

const respond = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

afterEach(() => {
  vi.unstubAllGlobals();
  server.url = "https://prompts.example.org";
});

describe("api.checkLogin", () => {
  it("sends the saved token to the current instance and returns the account", async () => {
    const fetchMock = vi.fn(async () => respond(200, { user: { id: "u1", email: "me@example.org" } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await checkLogin()).toEqual({ ok: true, email: "me@example.org" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://prompts.example.org/api/v1/user");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer lp_saved");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([401, 403])("calls a %s a rejected login", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(status, { error: "Invalid token" })));
    expect(await checkLogin()).toEqual({ ok: false, rejected: true, reason: "Invalid token" });
  });

  it("does not call a server error a rejected login", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(502, { error: "Bad gateway" })));
    expect(await checkLogin()).toMatchObject({ ok: false, rejected: false });
  });

  it("reports an unreachable instance without throwing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    expect(await checkLogin()).toEqual({ ok: false, rejected: false, reason: "fetch failed" });
  });
});

describe("redirects", () => {
  const listen = (respondTo: (req: IncomingMessage) => { status: number; location?: string }) =>
    new Promise<{ http: Server; url: string; seen: IncomingMessage[] }>((resolve) => {
      const seen: IncomingMessage[] = [];
      const http = createServer((req, res) => {
        seen.push(req);
        const { status, location } = respondTo(req);
        res.writeHead(status, location ? { location } : {});
        res.end("{}");
      });
      http.listen(0, "127.0.0.1", () => resolve({ http, seen, url: `http://127.0.0.1:${(http.address() as AddressInfo).port}` }));
    });

  it("sends nothing to another server the current one redirects to", async () => {
    const other = await listen(() => ({ status: 200 }));
    const first = await listen((req) => ({ status: 307, location: `${other.url}${req.url}` }));
    try {
      server.url = first.url;
      const { api } = await import(/* @vite-ignore */ API);
      await expect(api.pollCliSession("s1", "verifier")).rejects.toThrow(`lynxp config set-url ${other.url}`);
      expect(await api.revokeToken(first.url, "lp_saved")).toBe(false);
      expect(first.seen).toHaveLength(2);
      expect(other.seen).toHaveLength(0);
    } finally {
      first.http.close();
      other.http.close();
    }
  });

  it.each([["/moved", 1], ["https://other.example.org/", 1]])("drops the body of a redirect to %s", async (location, dropped) => {
    const cancel = vi.fn();
    const fetchMock = vi
      .fn(async () => respond(200, { user: { id: "u1", email: "me@example.org" } }))
      .mockImplementationOnce(async () => new Response(new ReadableStream({ cancel }), { status: 308, headers: { location } }));
    vi.stubGlobal("fetch", fetchMock);
    await checkLogin();
    expect(cancel).toHaveBeenCalledTimes(dropped);
  });

  it("follows a redirect on the same server with the login", async () => {
    const one = await listen((req) => (req.url === "/moved" ? { status: 200 } : { status: 308, location: "/moved" }));
    try {
      server.url = one.url;
      const { api } = await import(/* @vite-ignore */ API);
      await api.getUser();
      expect(one.seen.map((r) => [r.url, r.headers.authorization])).toEqual([
        ["/api/v1/user", "Bearer lp_saved"],
        ["/moved", "Bearer lp_saved"],
      ]);
    } finally {
      one.http.close();
    }
  });

  it("keeps the login between the two hosted addresses, which are one server", async () => {
    server.url = "https://lynxprompt.geiser.cloud";
    const fetchMock = vi.fn(async (url: string) =>
      new URL(url).origin === server.url
        ? new Response(null, { status: 308, headers: { location: "https://lynxprompt.com/api/v1/user" } })
        : respond(200, { user: { id: "u1", email: "me@example.org" } })
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await checkLogin()).toEqual({ ok: true, email: "me@example.org" });
    const [url, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe("https://lynxprompt.com/api/v1/user");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer lp_saved");
  });

  it("keeps a blueprint id inside its own API path", async () => {
    const fetchMock = vi.fn(async () => respond(200, {}));
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import(/* @vite-ignore */ API);
    await api.getBlueprint("bp_x/../../user");
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(
      "https://prompts.example.org/api/v1/blueprints/bp_x%2F..%2F..%2Fuser"
    );
  });
});
