import { noteConnections, trustedProxy } from "@/lib/client-ip";
import { tidyUp } from "./cli-logins";
import { InstanceError } from "./instance";
import { logError } from "./log";
import { runtime } from "./runtime";
import { KeyError } from "./sealing";
import { SettingError } from "./settings";

/** Runs once before the first request. A server that may not serve ends here. */
export async function start(): Promise<void> {
  noteConnections();
  try {
    await runtime();
  } catch (error) {
    // These name a setting or a state of the database, never a value
    if (error instanceof SettingError || error instanceof KeyError || error instanceof InstanceError) console.error(`[lynxprompt] ${error.message}`);
    logError("the server does not start", error);
    process.exit(1);
  }
  if (trustedProxy() === null) {
    console.warn("[lynxprompt] TRUSTED_PROXY names no proxy, so rate limits count by the address of the connection. Behind a proxy all people share one count: set it to the number of proxies or to cloudflare, or to 0 when there is none.");
  }
  setInterval(() => void runtime().then((rt) => tidyUp(rt.db)).catch((error) => logError("tidy up", error)), 60_000).unref();
}
