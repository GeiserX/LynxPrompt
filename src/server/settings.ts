import { readFileSync } from "node:fs";
import { LIMITS } from "../../packages/core/src";
import { KeyError } from "./sealing";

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
    mail?: { server: { host: string; port: number; secure: boolean; requireTLS: boolean; auth?: { user: string; pass: string } }; from: string };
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

/** A setting that is on or off. An empty one is not set: Compose passes on an empty line of `.env`. */
export function isOn(env: Env, name: string, usually: boolean): boolean {
  const value = env[name];
  if (!value) return usually;
  if (value !== "true" && value !== "false") throw new SettingError(`${name} has to be true or false`);
  return value === "true";
}

/** `ALLOW_SIGNUP`, for the server and for the command that makes a new installation. */
export const signupAllowed = (env: Env) => isOn(env, "ALLOW_SIGNUP", true);

/** Reads one setting after the other and goes on when one is wrong. `done` then fails and names them all. */
export function settingReader() {
  const wrong: Error[] = [];
  return {
    read<T>(get: () => T): T {
      try {
        return get();
      } catch (error) {
        if (!(error instanceof SettingError || error instanceof KeyError)) throw error;
        wrong.push(error);
        // Nobody gets this value, because `done` fails
        return undefined as T;
      }
    },
    done(): void {
      if (wrong.length) throw Object.assign(wrong[0], { message: wrong.map((error) => error.message).join("\n") });
    },
  };
}

function address(env: Env): URL {
  const text = env.NEXTAUTH_URL || env.APP_URL || "";
  if (!URL.canParse(text) || !/^https?:$/.test(new URL(text).protocol)) throw new SettingError("NEXTAUTH_URL has to be the address of this server, with http:// or https:// in front, such as https://prompts.example.com");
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
  const { read, done } = settingReader();
  const need = (name: string, why: string): string => read(() => {
    if (!env[name]) throw new SettingError(`${name} is not set: ${why}`);
    return env[name];
  });
  const client = (name: string): Client | undefined =>
    read(() => isOn(env, `ENABLE_${name}_OAUTH`, false))
      ? { clientId: need(`${name}_CLIENT_ID`, `ENABLE_${name}_OAUTH needs it`), clientSecret: need(`${name}_CLIENT_SECRET`, `ENABLE_${name}_OAUTH needs it`) }
      : undefined;
  const url = read(() => address(env));
  const port = read(() => mailPort(env.SMTP_PORT));
  const [byMail, turnstile] = [read(() => isOn(env, "ENABLE_EMAIL_AUTH", true)), read(() => isOn(env, "ENABLE_TURNSTILE", false))];
  // Port 465 is TLS from the first byte. Every other port has to switch to it before anything of the mail goes out
  const requireTLS = read(() => isOn(env, "SMTP_REQUIRE_TLS", true)) && port !== 465;
  const settings = {
    origin: url?.origin,
    maxInstanceBytes: read(() => instanceBytes(env.INSTANCE_STORAGE_BYTES)),
    signupClosedByOperator: !read(() => signupAllowed(env)),
    signIn: {
      secret: need("NEXTAUTH_SECRET", "the sign-in needs it (openssl rand -hex 32)"),
      mail:
        byMail && env.SMTP_HOST
          ? {
              server: { host: env.SMTP_HOST, port, secure: port === 465, requireTLS, ...(env.SMTP_USER ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD ?? "" } } : {}) },
              from: env.SMTP_FROM || `noreply@${url?.hostname}`,
            }
          : undefined,
      github: client("GITHUB"),
      google: client("GOOGLE"),
      turnstileSecret: turnstile ? need("TURNSTILE_SECRET_KEY", "ENABLE_TURNSTILE needs it") : undefined,
      termsVersion: env.TERMS_VERSION || undefined,
      privacyVersion: env.PRIVACY_VERSION || undefined,
    },
    site: {
      name: siteName(env),
      contact: env.CONTACT_EMAIL || undefined,
      turnstileSiteKey: turnstile ? need("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "ENABLE_TURNSTILE needs it") : undefined,
      terms: read(() => legalText(env, "TERMS")),
      privacy: read(() => legalText(env, "PRIVACY")),
    },
  };
  done();
  return settings;
}
