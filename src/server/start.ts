import { noteConnections, trustedProxy } from "@/lib/client-ip";
import { tidyUp } from "./cli-logins";
import { InstanceError } from "./instance";
import { logError } from "./log";
import { runtime } from "./runtime";
import { KeyError } from "./sealing";
import { SettingError } from "./settings";

const UPGRADE_GUIDE = "https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md";

/** Runs once before the first request. A server that may not serve ends here. */
export async function start(): Promise<void> {
  noteConnections();
  try {
    const { signIn } = await runtime();
    if (!signIn.mail && !signIn.github && !signIn.google) {
      console.warn("[lynxprompt] Nobody can sign in: no way is set up. Set SMTP_HOST, or ENABLE_GITHUB_OAUTH or ENABLE_GOOGLE_OAUTH with the id and the secret.");
    }
  } catch (error) {
    // These name a setting or a state of the database, never a value
    if (error instanceof SettingError || error instanceof KeyError || error instanceof InstanceError) for (const line of error.message.split("\n")) console.error(`[lynxprompt] ${line}`);
    if (process.env.DATABASE_URL_USERS || process.env.DB_USERS_HOST) console.error(`[lynxprompt] These are the settings of 4.x. Version 5 has changed nothing. How to bring your data over, or go back: ${UPGRADE_GUIDE}`);
    logError("the server does not start", error);
    process.exit(1);
  }
  if (trustedProxy() === null) {
    console.warn("[lynxprompt] TRUSTED_PROXY is not set, so rate limits count by the address of the connection. Behind a proxy all people share one count: set it to the number of proxies or to cloudflare, or to 0 when there is none.");
  }
  setInterval(() => void runtime().then((rt) => tidyUp(rt.db)).catch((error) => logError("tidy up", error)), 60_000).unref();
}
