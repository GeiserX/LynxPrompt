import { LIMITS, type Limit } from "../../packages/core/src";
import { ApiError } from "./api/errors";

// Counts per window, in the memory of this process. A restart forgets them.
type Count = { left: number; until: number };
const counts = new Map<string, Count>();
const MOST_KEYS = 100_000;

/** Seconds to wait, or null when there was room. Takes one from the count of `key`. */
export function takeOne(limit: Limit, key: string, windowSeconds = 60, now = Date.now()): number | null {
  const at = `${limit}:${key}`;
  let count = counts.get(at);
  if (!count || count.until <= now) {
    counts.delete(at);
    if (counts.size >= MOST_KEYS) for (const [k, c] of counts) if (c.until <= now) counts.delete(k);
    // Still full of live ones: the oldest goes, so memory stays bounded
    if (counts.size >= MOST_KEYS) counts.delete(counts.keys().next().value!);
    counts.set(at, (count = { left: LIMITS[limit], until: now + windowSeconds * 1000 }));
  }
  if (count.left > 0) {
    count.left--;
    return null;
  }
  return Math.ceil((count.until - now) / 1000);
}

export function limitRate(limit: Limit, key: string): void {
  const wait = takeOne(limit, key);
  if (wait !== null) throw new ApiError("rate_limited", { retryAfterSeconds: wait });
}

/** For tests: every count starts again. */
export const forgetRates = () => counts.clear();
