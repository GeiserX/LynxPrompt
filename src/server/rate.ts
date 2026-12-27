import { isIPv6 } from "node:net";
import { LIMITS, type Limit } from "../../packages/core/src";
import { ApiError } from "./api/errors";

// Counts per window, in the memory of this process. A restart forgets them.
type Count = { left: number; until: number };
/** Whom a count is for: a network address, or a name like an account or a mail address. */
export type Counted = { address: string } | { owner: string };

const MOST_KEYS = 100_000;
const SWEEP_MS = 1000;
/** Apart, because anyone can come from many addresses, and that must not push out the counts of the owners. */
const tables = { address: { counts: new Map<string, Count>(), swept: 0 }, owner: { counts: new Map<string, Count>(), swept: 0 } };

/**
 * What an address is counted by. One line at home has a whole /64 of IPv6, so
 * the last half says nothing about who it is. Only for counting: whoever shows
 * an address shows all of it.
 */
export function networkOf(address: string): string {
  if (!isIPv6(address)) return address;
  const [front, back] = new URL(`http://[${address.split("%")[0]}]`).hostname.slice(1, -1).split("::").map((half) => half.split(":").filter(Boolean));
  const groups = back ? [...front, ...Array<string>(8 - front.length - back.length).fill("0"), ...back] : front;
  // An IPv4 address as a socket for both kinds writes it
  if (groups.slice(0, 6).join(":") === "0:0:0:0:0:ffff") return groups.slice(6).flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]).join(".");
  return `${groups.slice(0, 4).join(":")}::/64`;
}

/** Seconds to wait, or null when there was room. Takes one from the count. */
export function takeOne(limit: Limit, who: Counted, windowSeconds = 60, now = Date.now()): number | null {
  const table = "address" in who ? tables.address : tables.owner;
  const { counts } = table;
  const at = `${limit}:${"address" in who ? networkOf(who.address) : who.owner}`;
  let count = counts.get(at);
  if (!count || count.until <= now) {
    counts.delete(at);
    // Looking through all of them costs time, so not for every new one
    if (counts.size >= MOST_KEYS && Math.abs(now - table.swept) >= SWEEP_MS) {
      table.swept = now;
      for (const [k, c] of counts) if (c.until <= now) counts.delete(k);
    }
    // Still full: the oldest goes, so memory stays bounded
    if (counts.size >= MOST_KEYS) counts.delete(counts.keys().next().value!);
    counts.set(at, (count = { left: LIMITS[limit], until: now + windowSeconds * 1000 }));
  }
  if (count.left > 0) {
    count.left--;
    return null;
  }
  return Math.ceil((count.until - now) / 1000);
}

export function limitRate(limit: Limit, who: Counted): void {
  const wait = takeOne(limit, who);
  if (wait !== null) throw new ApiError("rate_limited", { retryAfterSeconds: wait });
}

/** For tests: every count starts again. */
export function forgetRates(): void {
  for (const table of Object.values(tables)) {
    table.counts.clear();
    table.swept = 0;
  }
}
