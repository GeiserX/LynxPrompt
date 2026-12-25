import { getClientIP } from "@/lib/client-ip";
import { whoAsks, type Who } from "./access";
import { ApiError } from "./api/errors";
import { findItem } from "./items";
import { logError } from "./log";
import { takeOne } from "./rate";
import { runtime, type Runtime } from "./runtime";
import { revokeThisToken } from "./tokens";

// What stays of 4.x, as spec/v1.json says. What is gone is answered in src/proxy.ts.

const answer = (body: object, status = 200, headers = {}) => Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });

/** `lynxp logout` of 4.x. Only a token in the header counts: no page calls this, so a cookie proves nothing here. */
export async function revokeFromOldClient(request: Request): Promise<Response> {
  try {
    const rt = await runtime();
    const who: Who = request.headers.has("authorization") ? await whoAsks(rt.db, request) : { kind: "nobody" };
    if (who.kind !== "token") throw new ApiError("invalid_credential");
    await revokeThisToken(rt, who);
    return answer({ success: true });
  } catch (error) {
    if (error instanceof ApiError && error.code === "invalid_credential") {
      // Only these count. The old client throws its token away whatever the answer is, so a live one is always revoked
      const wait = takeOne("requestsPerMinute", { address: getClientIP(request) });
      if (wait !== null) return answer({ error: "Too many requests" }, 429, { "Retry-After": String(wait) });
      return answer({ error: "Invalid or missing API token" }, 401);
    }
    logError("old token revocation failed", error);
    return answer({ error: "Failed to revoke token" }, 500);
  }
}

/** The page of an item that has an old address, or null for the common 404, also after too many requests. A cookie that is not live counts as nobody. */
export async function findOldPage(rt: Runtime, request: { headers: Headers }, oldId: string): Promise<string | null> {
  if (takeOne("requestsPerMinute", { address: getClientIP(request) }) !== null) return null;
  const id = oldId.replace(/^(bp_|usr_)/, "");
  const refused = (...codes: string[]) => (error: unknown) => {
    if (error instanceof ApiError && codes.includes(error.code)) return null;
    throw error;
  };
  const who = (await whoAsks(rt.db, request).catch(refused("invalid_credential"))) ?? ({ kind: "nobody" } as const);
  const item = await findItem(rt, who, id).catch(refused("not_found", "invalid_credential"));
  return item && `/c/${item.collectionId}/${item.id}`;
}
