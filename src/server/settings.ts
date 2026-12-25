import { readFileSync } from "node:fs";
import { LIMITS } from "../../packages/core/src";

// The settings of the server, read once at the start.

/** A setting that the server cannot start with. Names the variable, never its value. */
export class SettingError extends Error {
  name = "SettingError";
}

type Env = Record<string, string | undefined>;
type Client = { clientId: string; clientSecret: string };

export type Settings = {
  /** The one origin whose pages may write. Links in mails start with it. */
  origin: string;
  maxInstanceBytes: number;
  signupClosedByOperator: boolean;
  /** The ways to sign in that this server offers, and what they need. */
  signIn: {
    secret: string;
    mail?: { server: { host: string; port: number; secure: boolean; auth?: { user: string; pass: string } }; from: string };
    github?: Client;
    google?: Client;
    turnstileSecret?: string;
    /** What a sign-in agrees to, on a server that has terms. */
    termsVersion?: string;
    privacyVersion?: string;
  };
  /** What the pages say about this server. */
  site: {
    name: string;
    /** Whom to ask for permission to publish. */
    contact?: string;
    turnstileSiteKey?: string;
    /** The texts of the operator, as Markdown. Without one there is no such page. */
    terms?: string;
    privacy?: string;
  };
};

const on = (value: string | undefined, usually: boolean) => (value ? value === "true" || value === "1" : usually);

function address(env: Env): URL {
  const text = env.NEXTAUTH_URL || env.APP_URL || "";
  if (!URL.canParse(text) || !/^https?:$/.test(new URL(text).protocol)) throw new SettingError("NEXTAUTH_URL has to be the address of this server");
  // Pages put it into commands for a terminal
  if (!/^([a-z0-9.-]+|\[[0-9a-f:.]+\])$/.test(new URL(text).hostname)) throw new SettingError("NEXTAUTH_URL has a host name with characters that no host has");
  return new URL(text);
}

function mailPort(text: string | undefined): number {
  if (!text) return 587;
  if (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > 65_535) throw new SettingError("SMTP_PORT has to be a port, from 1 to 65535");
  return Number(text);
}

function instanceBytes(text: string | undefined): number {
  if (!text) return LIMITS.storedBytesPerInstance;
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) throw new SettingError("INSTANCE_STORAGE_BYTES has to be a whole number of bytes");
  return Number(text);
}

/** The Markdown text of `TERMS_FILE` or `PRIVACY_FILE`. Nobody agrees to a text that no page shows. */
function legalText(env: Env, name: "TERMS" | "PRIVACY"): string | undefined {
  const [file, version] = [env[`${name}_FILE`], env[`${name}_VERSION`]];
  if (!file) {
    if (version) throw new SettingError(`${name}_FILE is not set: ${name}_VERSION needs it`);
    return undefined;
  }
  try {
    return readFileSync(/*turbopackIgnore: true*/ file, "utf8");
  } catch {
    throw new SettingError(`${name}_FILE has to be a file that this server can read`);
  }
}

/** The name on the pages. */
export const siteName = (env: Env) => env.APP_NAME || "LynxPrompt";

export function readSettings(env: Env): Settings {
  const need = (name: string, why: string): string => {
    if (!env[name]) throw new SettingError(`${name} is not set: ${why}`);
    return env[name];
  };
  const client = (name: string): Client | undefined =>
    on(env[`ENABLE_${name}_OAUTH`], false)
      ? { clientId: need(`${name}_CLIENT_ID`, `ENABLE_${name}_OAUTH needs it`), clientSecret: need(`${name}_CLIENT_SECRET`, `ENABLE_${name}_OAUTH needs it`) }
      : undefined;
  const { origin, hostname } = address(env);
  const port = mailPort(env.SMTP_PORT);
  return {
    origin,
    maxInstanceBytes: instanceBytes(env.INSTANCE_STORAGE_BYTES),
    signupClosedByOperator: env.ALLOW_SIGNUP === "false",
    signIn: {
      secret: need("NEXTAUTH_SECRET", "the sign-in needs it (openssl rand -hex 32)"),
      mail:
        on(env.ENABLE_EMAIL_AUTH, true) && env.SMTP_HOST
          ? {
              server: { host: env.SMTP_HOST, port, secure: port === 465, ...(env.SMTP_USER ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD ?? "" } } : {}) },
              from: env.SMTP_FROM || `noreply@${hostname}`,
            }
          : undefined,
      github: client("GITHUB"),
      google: client("GOOGLE"),
      turnstileSecret: on(env.ENABLE_TURNSTILE, false) ? need("TURNSTILE_SECRET_KEY", "ENABLE_TURNSTILE needs it") : undefined,
      termsVersion: env.TERMS_VERSION || undefined,
      privacyVersion: env.PRIVACY_VERSION || undefined,
    },
    site: {
      name: siteName(env),
      contact: env.CONTACT_EMAIL || undefined,
      turnstileSiteKey: on(env.ENABLE_TURNSTILE, false) ? need("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "ENABLE_TURNSTILE needs it") : undefined,
      terms: legalText(env, "TERMS"),
      privacy: legalText(env, "PRIVACY"),
    },
  };
}
