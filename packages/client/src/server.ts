import { isIP } from "node:net";
import { Problem } from "./problem";
import { line } from "./text";

export const OFFICIAL = "https://lynxprompt.com";
/** Addresses of 4.x that lead to the same accounts. */
const SAME = new Map([["https://lynxprompt.geiser.cloud", OFFICIAL]]);

const inPrivateRange = (ip: string): boolean => {
  if (isIP(ip) === 6) return /^(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/i.test(ip);
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
};
export const isLoopback = (host: string): boolean => host === "localhost" || host === "[::1]" || (isIP(host) === 4 && host.startsWith("127."));

export type Judged = { verdict: "ok" | "ask"; origin: string } | { verdict: "refused"; reason: string };

/** What client.json says about a server address. */
export function judgeServer(address: string): Judged {
  const refused = (reason: string): Judged => ({ verdict: "refused", reason });
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return refused("it is not an address. It has to start with https://");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return refused("it has to start with https://");
  if (url.username || url.password) return refused("an address holds no name or password");
  if (url.pathname !== "/" || url.search || url.hash) return refused("give the address of the server only, without a path");
  const { hostname: host, origin } = url;
  if (url.protocol === "https:" || isLoopback(host)) return { verdict: "ok", origin: SAME.get(origin) ?? origin };
  const ip = host.replace(/^\[|\]$/g, "");
  const near = isIP(ip) ? inPrivateRange(ip) : /^[a-z0-9-]+(\.local)?$/.test(host);
  return near ? { verdict: "ask", origin } : refused("http sends the token and the files in the clear. Use https");
}

/** The origin of an address, or the reason why it cannot be used. */
export function originOf(address: string): { origin: string; ask: boolean } {
  const judged = judgeServer(address);
  if (judged.verdict === "refused") throw new Problem("server_refused", line`The server address ${address} cannot be used: ${judged.reason}.`);
  return { origin: judged.origin, ask: judged.verdict === "ask" };
}
