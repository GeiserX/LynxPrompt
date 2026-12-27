// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { Refused } from "../../packages/core/src/refused";
import { writeZip } from "../../packages/core/src/zip";
import { api, apiAll, filesOf, filesOfVersion, Refusal, textOf } from "@/lib/api";
import { explain } from "@/lib/problems";
import { openZip } from "@/lib/zip";

const FILES = [{ path: "SKILL.md", data: new TextEncoder().encode("hello\n"), executable: false }];
const answers = (answer: () => Response | Promise<Response>) => {
  const fetch = vi.fn((_url: string, _init: RequestInit) => Promise.resolve().then(answer));
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
afterEach(() => vi.unstubAllGlobals());

describe("how a page asks the API", () => {
  it("sends JSON with the session of this browser", async () => {
    const fetch = answers(() => Response.json({ id: "a" }));
    expect(await api("POST", "/collections", { json: { name: "Tools" }, query: { q: "a b&c" } })).toEqual({ id: "a" });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("/api/v2/collections?q=a+b%26c");
    expect(init).toMatchObject({ method: "POST", body: '{"name":"Tools"}', credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" } });
  });
  it("sends a read link alone, without the session", async () => {
    const fetch = answers(() => Response.json({}));
    await api("GET", "/me", { bearer: "lpr_1" });
    await api("GET", "/me");
    expect(fetch.mock.calls.map(([, init]: any) => [init.credentials, init.headers.Authorization])).toEqual([["omit", "Bearer lpr_1"], ["same-origin", undefined]]);
  });
  it("reads a list to its end, page after page, with the same question", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => { asked.push(url); return Response.json(asked.length < 3 ? { data: [asked.length], nextCursor: `c${asked.length}` } : { data: [3], nextCursor: null }); });
    const parts: number[][] = [];
    expect(await apiAll<number>("/items", { kind: "skill" }, { each: (rows) => { parts.push(rows); } })).toEqual([1, 2, 3]);
    expect(parts).toEqual([[1], [2], [3]]);
    expect(asked).toEqual(["", "&cursor=c1", "&cursor=c2"].map((more) => `/api/v2/items?kind=skill&limit=100${more}`));
  });
  it("sends files as one zip, and none when nothing changed", async () => {
    const fetch = answers(() => new Response(null, { status: 204 }));
    expect(await api("POST", "/items", { meta: { kind: "skill" }, files: FILES })).toBeUndefined();
    await api("POST", "/items", { meta: { kind: "skill" }, files: [] });
    const [full, empty] = fetch.mock.calls.map(([, init]) => init.body as FormData);
    expect(full.get("meta")).toBe('{"kind":"skill"}');
    expect(await openZip(new Uint8Array(await (full.get("archive") as File).arrayBuffer()))).toEqual(FILES);
    expect(empty.has("archive")).toBe(false);
  });
  it("reads the files of an item and of an old version", async () => {
    const fetch = answers(() => new Response(writeZip(FILES) as BodyInit, { headers: { "X-Item-Version": "7" } }));
    expect(await filesOf("i1")).toEqual({ files: FILES, version: 7 });
    expect(await filesOfVersion("i1", 3)).toEqual(FILES);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/v2/items/i1/archive", "/api/v2/items/i1/versions/3/archive"]);
  });
});

describe("how a page learns of a refusal", () => {
  const refusal = (answer: () => Response | Promise<Response>) => { answers(answer); return api("GET", "/items").catch((e: unknown) => e); };
  it("keeps the code and the details", async () => {
    const error = await refusal(() => Response.json({ error: "wrong_code", details: { triesLeft: 2 } }, { status: 400 }));
    expect(error).toBeInstanceOf(Refusal);
    expect(error).toMatchObject({ code: "wrong_code", details: { triesLeft: 2 }, message: "The code is wrong. 2 tries are left." });
  });
  it("tells a lost connection from a broken server", async () => {
    expect(await refusal(() => { throw new TypeError("no network"); })).toMatchObject({ code: "offline" });
    // A proxy in front answers with a page
    expect(await refusal(() => new Response("<h1>Bad gateway</h1>", { status: 502 }))).toMatchObject({ code: "offline" });
    // One that refuses by itself says nothing about the server
    expect(await refusal(() => new Response("<html>", { status: 403 }))).toMatchObject({ code: "" });
  });
  it("does not know whether a write was done when its answer is lost, and says where to look", async () => {
    const lost: (() => Response)[] = [
      () => { throw new TypeError("no network"); }, () => new Response("<h1>Bad gateway</h1>", { status: 502 }), () => new Response("{", { status: 201 }),
    ];
    for (const answer of lost) {
      answers(answer);
      await expect(api("POST", "/items", { json: {}, unclear: "Look at your library first." })).rejects.toMatchObject({ code: "unclear", message: "Look at your library first." });
      await expect(api("DELETE", "/items/a")).rejects.toThrow("not clear whether this was done");
    }
  });
  it("does not wait without end, and longer for files than for a text", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("fetch", (_url: string, { signal }: RequestInit) => new Promise((_, fail) => signal?.addEventListener("abort", () => fail(signal.reason))));
      const after = async (ask: Promise<unknown>) => {
        let end: unknown = "waits";
        void ask.catch((problem) => { end = problem.code; });
        const seen: unknown[] = [];
        for (const seconds of [85, 10, 80, 10]) { await vi.advanceTimersByTimeAsync(seconds * 1000); seen.push(end); }
        return seen;
      };
      expect(await after(api("GET", "/items"))).toEqual(Array(4).fill("offline").with(0, "waits"));
      expect(await after(api("POST", "/collections", { json: {} }))).toEqual(Array(4).fill("unclear").with(0, "waits"));
      expect(await after(api("POST", "/items", { meta: {}, files: FILES }))).toEqual(["waits", "waits", "waits", "unclear"]);
    } finally { vi.useRealTimers(); }
  });
  it("takes a 204 with an empty body, as a browser gives it", async () => {
    vi.stubGlobal("fetch", async () => ({ status: 204, ok: true, headers: new Headers(), body: new ReadableStream({ start: (c) => c.close() }) }));
    await expect(api("DELETE", "/items/i1")).resolves.toBeUndefined();
  });
  it("ends an answer that stops in the middle, and no download that goes on", async () => {
    vi.useFakeTimers();
    try {
      let parts!: ReadableStreamDefaultController<Uint8Array>;
      const starts = (status: number, headers = {}) => vi.stubGlobal("fetch", async (_url: string, { signal }: RequestInit) => {
        const body = new ReadableStream<Uint8Array>({ start: (c) => { parts = c; signal!.addEventListener("abort", () => c.error(signal!.reason)); } });
        return new Response(body, { status, headers });
      });
      const end = async (ask: Promise<unknown>) => {
        let code: unknown = "waits";
        void ask.then(() => { code = "done"; }, (problem) => { code = problem.code; });
        await vi.advanceTimersByTimeAsync(55_000);
        const early = code;
        await vi.advanceTimersByTimeAsync(10_000);
        return [early, code];
      };
      for (const [status, read, written] of [[200, "offline", "unclear"], [502, "offline", "unclear"], [403, "", ""]] as const) {
        starts(status);
        expect(await end(api("GET", "/items")), String(status)).toEqual(["waits", read]);
        starts(status);
        expect(await end(api("POST", "/items", { meta: {} })), String(status)).toEqual(["waits", written]);
      }
      starts(200);
      expect(await end(filesOfVersion("i1", 1))).toEqual(["waits", "offline"]);

      starts(200, { "X-Item-Version": "3" });
      const zip = writeZip(FILES);
      const slow = filesOf("i1");
      for (const byte of zip) {
        await vi.advanceTimersByTimeAsync(50_000);
        parts.enqueue(Uint8Array.of(byte));
      }
      parts.close();
      expect(await slow).toEqual({ files: FILES, version: 3 });
    } finally { vi.useRealTimers(); }
  });
  it("lets a long download come to its end", async () => {
    vi.useFakeTimers();
    try {
      let given: AbortSignal | undefined;
      vi.stubGlobal("fetch", async (_url: string, { signal }: RequestInit) => { given = signal!; return new Response(writeZip(FILES) as BodyInit); });
      await filesOf("i1");
      await vi.advanceTimersByTimeAsync(600_000);
      expect(given?.aborted).toBe(false);
    } finally { vi.useRealTimers(); }
  });
  it("tells a guest that the link does not work, and nobody else", async () => {
    answers(() => Response.json({ error: "invalid_credential" }, { status: 401 }));
    await expect(api("GET", "/items", { bearer: "lpr_1" })).rejects.toMatchObject({
      code: "link_gone",
      message: "This read link does not work. It is mistyped or cut off, has expired, or was revoked. If it is the one that you got, ask the person who sent it for a new one.",
    });
    await expect(api("GET", "/items")).rejects.toMatchObject({ code: "invalid_credential" });
  });
  it("knows how long to wait, also from a proxy that says it only in the header", async () => {
    const wait = async (answer: () => Response) => { answers(answer); return api("POST", "/items", { json: {} }).catch((e: Refusal) => [e.code, e.details]); };
    expect(await wait(() => Response.json({ error: "rate_limited", details: { retryAfterSeconds: 5 } }, { status: 429 }))).toEqual(["rate_limited", { retryAfterSeconds: 5 }]);
    expect(await wait(() => new Response("<h1>Slow down</h1>", { status: 429, headers: { "Retry-After": "7" } }))).toEqual(["rate_limited", { retryAfterSeconds: 7 }]);
    expect(await wait(() => new Response("", { status: 429, headers: { "Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT" } }))).toEqual(["rate_limited", { retryAfterSeconds: 5 }]);
    expect(await wait(() => new Response("<h1>Too large</h1>", { status: 413 }))).toEqual(["request_too_large", {}]);
  });
  it("reports a zip that broke off", async () => {
    answers(() => new Response(new ReadableStream({ start: (c) => { c.enqueue(new Uint8Array(3)); c.error(new Error("cut")); } })));
    await expect(filesOf("i1")).rejects.toMatchObject({ code: "offline" });
  });
  it("has a text for all that can go wrong, and shows no raw error", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(textOf(new Refusal("not_found"))).toBe(explain("not_found"));
    expect(textOf(new Refused("archive_refused", { rule: "encrypted" }))).toBe("The zip has a password. Make one without.");
    expect(textOf(new Refused("limit_exceeded", { limit: "folders", max: 10_000, actual: 10_001 }))).toContain("10,000 folders and files");
    expect(textOf(new Refused("limit_exceeded", { limit: "depth", max: 60, actual: 61 }))).toContain("60 folders inside each other");
    expect(textOf(new Error("x is not a function"))).toBe(explain("no such code"));
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
});
