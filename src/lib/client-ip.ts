import { subscribe } from "node:diagnostics_channel";
import type { IncomingMessage } from "node:http";

// The address that the rate limits count by. A client can write any address
// header, so only what a proxy of the operator wrote is read, and only when
// `TRUSTED_PROXY` says that there is one:
//
// - empty or 0: no proxy. The address of the connection.
// - n: n proxies in front, and each one appends the address it was called from
//   to X-Forwarded-For. The n-th entry from the right.
// - cloudflare: the CF-Connecting-IP header, which Cloudflare always overwrites.
//
// A request without the entry that has to be there did not come through the
// proxies, so it counts by its connection.

// Next.js gives a route no socket. The start hook writes the address of the
// connection over this header on every request, before Next.js sees it.
const CONNECTION = "x-lynxprompt-connection";
const hook = globalThis as { lynxpromptConnection?: true };

export function noteConnections(): void {
  if (hook.lynxpromptConnection) return;
  hook.lynxpromptConnection = true;
  subscribe("http.server.request.start", (message) => {
    const { request } = message as { request: IncomingMessage };
    request.headers[CONNECTION] = request.socket.remoteAddress ?? "unknown";
  });
}

/** `cloudflare`, or the number of proxies, or null when the setting says neither. */
export function trustedProxy(env: Record<string, string | undefined> = process.env): "cloudflare" | number | null {
  const setting = (env.TRUSTED_PROXY ?? "").trim().toLowerCase();
  return setting === "cloudflare" ? setting : /^\d+$/.test(setting) ? Number(setting) : null;
}

export function getClientIP(request: { headers: Headers }): string {
  // Without the hook a client could have written the header itself
  const connection = (hook.lynxpromptConnection && request.headers.get(CONNECTION)) || "unknown";
  const proxies = trustedProxy() ?? 0;
  if (proxies === "cloudflare") return request.headers.get("cf-connecting-ip")?.trim() || connection;
  const entries = (request.headers.get("x-forwarded-for") ?? "").split(",").map((entry) => entry.trim());
  return (proxies > 0 && entries.at(-proxies)) || connection;
}
