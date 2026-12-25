import type { ClientConfig } from "pg";
import { tlsOf } from "../schema";
import type { SignInConfig } from "./rules";

export const STORES = ["users", "app", "blog", "support"] as const;
export type Store = (typeof STORES)[number];

export type ImportSettings = {
  /** An address per store, `absent`, or undefined when nobody said anything. */
  sources: Record<Store, string | undefined>;
  target: string;
  /** For the target alone. The address of a source says it itself. */
  tls?: Pick<ClientConfig, "ssl">;
  /** Folders with uploaded files, by the name they get in the export. */
  uploads: { root: string; folder: string }[];
  cutoverAt: string;
  signIn: { source: SignInConfig; target: SignInConfig };
  signupOpen: boolean;
  acceptedLost: number | null;
  exportFolder: string;
};

/** A setting is missing or cannot be read. The message names it and never shows its value. */
export class SettingsError extends Error {}

type Env = Record<string, string | undefined>;

/** Nothing has a default that hides a decision: what is not said stops the job. */
export function readSettings(env: Env = process.env): ImportSettings {
  const need = (name: string, form: string, ok: (value: string) => boolean): string => {
    const value = env[name];
    if (!value || !ok(value)) throw new SettingsError(`${name} has to be ${form}`);
    return value;
  };
  const oneOf = (name: string, values: string[]) => need(name, values.join(" or "), (v) => values.includes(v));
  const signIn = (name: string, ways: string[]): SignInConfig => {
    const listed = (v: string) => v.split(",");
    const value = need(name, `\`none\` or a list of ${ways.join(", ")}`, (v) => v === "none" || listed(v).every((w) => ways.includes(w)));
    const has = listed(value);
    return { mail: has.includes("mail"), sso: has.includes("sso"), providers: has.filter((w) => w === "github" || w === "google") };
  };

  const uploads = need("IMPORT_UPLOADS", "`absent` or a list of name=folder", (v) => v === "absent" || v.split(",").every((p) => /^[a-z0-9-]+=./.test(p)));
  const roots = uploads === "absent" ? [] : uploads.split(",").map((p) => ({ root: p.slice(0, p.indexOf("=")), folder: p.slice(p.indexOf("=") + 1) }));
  if (new Set(roots.map((r) => r.root)).size !== roots.length) throw new SettingsError("IMPORT_UPLOADS names a folder twice");
  // `Date` turns 31 February into 3 March
  const isTime = (v: string) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v.slice(0, 19));
  const time = need("IMPORT_CUTOVER_AT", "a time in UTC like 2026-01-31T12:00:00Z", isTime);
  const accepted = env.IMPORT_ACCEPT_LOST ? Number(need("IMPORT_ACCEPT_LOST", "a number", (v) => /^\d{1,9}$/.test(v))) : null;

  return {
    // The import itself judges these four: a store that nobody named has its own reason to stop
    sources: { users: env.IMPORT_USERS_URL, app: env.IMPORT_APP_URL, blog: env.IMPORT_BLOG_URL, support: env.IMPORT_SUPPORT_URL },
    target: need("DATABASE_OWNER_URL", "the address of the new database, with the login of its owner", (v) => URL.canParse(v)),
    tls: tlsOf(env, "DATABASE_OWNER_URL"),
    uploads: roots,
    cutoverAt: new Date(time).toISOString(),
    signIn: {
      source: signIn("IMPORT_OLD_SIGN_IN", ["mail", "github", "google", "sso"]),
      target: signIn("IMPORT_NEW_SIGN_IN", ["mail", "github", "google"]),
    },
    signupOpen: oneOf("IMPORT_OLD_SIGN_UP", ["open", "closed"]) === "open",
    acceptedLost: accepted,
    exportFolder: need("IMPORT_EXPORT_FOLDER", "a folder that does not exist yet", () => true),
  };
}
