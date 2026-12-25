import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getClientIP, noteConnections } from "@/lib/client-ip";

const LOCAL = "127.0.0.1";
let server: Server;

// What the server counts by for a request over a real connection
async function seen(headers: Record<string, string> = {}): Promise<string> {
  const answer = await fetch(`http://${LOCAL}:${(server.address() as AddressInfo).port}`, { headers });
  return answer.text();
}
const direct = (headers: Record<string, string>) => getClientIP({ headers: new Headers(headers) });

describe("getClientIP", () => {
  beforeAll(async () => {
    server = createServer((request, response) => response.end(getClientIP({ headers: new Headers(request.headers as Record<string, string>) })));
    await new Promise<void>((done) => server.listen(0, LOCAL, done));
  });
  afterAll(() => server.close());
  // The hook stays for the whole process, so what a request finds without it is read before
  let before: string;
  beforeAll(async () => {
    before = await seen({ "x-lynxprompt-connection": "6.6.6.6", "x-forwarded-for": "6.6.6.6" });
    noteConnections();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("believes no header before the start hook runs", async () => {
    expect(before).toBe("unknown");
    expect(await seen()).toBe(LOCAL);
  });

  it.each(["", "0", "yes", "-1"])("counts by the connection when TRUSTED_PROXY is %j", async (setting) => {
    vi.stubEnv("TRUSTED_PROXY", setting);
    const written = { "x-forwarded-for": "6.6.6.6", "cf-connecting-ip": "6.6.6.6", "x-real-ip": "6.6.6.6", "x-lynxprompt-connection": "6.6.6.6" };
    expect(await seen(written)).toBe(LOCAL);
  });

  it("takes the entry that the proxy appended, not the ones that the client wrote", () => {
    vi.stubEnv("TRUSTED_PROXY", "1");
    expect(direct({ "x-forwarded-for": "6.6.6.6, 203.0.113.9", "cf-connecting-ip": "6.6.6.6" })).toBe("203.0.113.9");
    vi.stubEnv("TRUSTED_PROXY", "2");
    expect(direct({ "x-forwarded-for": "6.6.6.6, 203.0.113.9, 10.0.0.2" })).toBe("203.0.113.9");
  });

  it("counts by the connection when a request did not come through every proxy", async () => {
    vi.stubEnv("TRUSTED_PROXY", "2");
    expect(await seen({ "x-forwarded-for": "6.6.6.6" })).toBe(LOCAL);
    expect(await seen()).toBe(LOCAL);
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    expect(await seen({ "x-forwarded-for": "6.6.6.6" })).toBe(LOCAL);
  });

  it("reads CF-Connecting-IP when TRUSTED_PROXY=cloudflare", () => {
    vi.stubEnv("TRUSTED_PROXY", "cloudflare");
    expect(direct({ "cf-connecting-ip": "198.51.100.7", "x-forwarded-for": "6.6.6.6, 172.68.1.1" })).toBe("198.51.100.7");
  });
});
