import { noteConnections } from "@/lib/client-ip";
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
  setInterval(() => void runtime().then((rt) => tidyUp(rt.db)).catch((error) => logError("tidy up", error)), 60_000).unref();
}
