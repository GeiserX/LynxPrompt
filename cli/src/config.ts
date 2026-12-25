import Conf from "conf";
import { chmodSync } from "node:fs";
import { DEFAULT_API_URL, LEGACY_DEFAULT_API_URL } from "./utils/server-origin.js";

export { DEFAULT_API_URL };

interface User {
  id: string;
  email: string;
  name: string | null;
}

// One login per server. A token is only ever sent to the server that issued it,
// and switching servers with `lynxp config set-url` keeps the other logins.
interface StoredLogin {
  token: string;
  user?: User;
}

interface ConfigSchema {
  apiUrl: string;
  // Keyed by the server URL, without a trailing slash.
  tokens?: Record<string, StoredLogin>;
  // Files this user agreed to fill from a blueprint: "<server> <blueprint id> <file>".
  // Kept here because a project's own files are not proof of the user's consent.
  approvedFiles?: string[];
  // Single-login keys written by older versions; moved into `tokens` on load.
  token?: string;
  tokenApiUrl?: string;
  user?: User;
}

const config = new Conf<ConfigSchema>({
  projectName: "lynxprompt",
  // The file holds API tokens: readable by its owner only.
  configFileMode: 0o600,
  schema: {
    apiUrl: {
      type: "string",
      default: DEFAULT_API_URL,
    },
    tokens: {
      type: "object",
      additionalProperties: {
        type: "object",
        properties: {
          token: { type: "string" },
          user: {
            type: "object",
            properties: {
              id: { type: "string" },
              email: { type: "string" },
              name: { type: ["string", "null"] },
            },
          },
        },
        required: ["token"],
      },
    },
  },
  defaults: {
    apiUrl: DEFAULT_API_URL,
  },
});

// Older versions wrote the file with the default mode (0644 under a usual umask).
try {
  chmodSync(config.path, 0o600);
} catch {
  // No file yet, or a filesystem without POSIX modes.
}

function normalizeUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

// Read and write the whole map: conf treats dots in a key as a path, and
// every server URL has one.
function getLogins(): Record<string, StoredLogin> {
  return config.get("tokens") ?? {};
}

function setLogins(logins: Record<string, StoredLogin>): void {
  if (Object.keys(logins).length === 0) {
    config.delete("tokens");
  } else {
    config.set("tokens", logins);
  }
}

// Move a login saved by an older version into the map. Its server is
// tokenApiUrl, or for the oldest versions the apiUrl saved next to it.
const legacyToken = config.get("token");
if (legacyToken) {
  const url = normalizeUrl(config.get("tokenApiUrl") ?? config.get("apiUrl"));
  const logins = getLogins();
  if (!logins[url]) {
    const user = config.get("user");
    logins[url] = user ? { token: legacyToken, user } : { token: legacyToken };
    setLogins(logins);
  }
}
for (const key of ["token", "tokenApiUrl", "user"] as const) {
  if (config.has(key)) config.delete(key);
}

// Both hosted addresses use the same accounts. Update the saved URL and login
// together. Keep the old login while an explicit override still uses that host.
{
  const savedUrl = config.get("apiUrl");
  const usesLegacyDefault = normalizeUrl(savedUrl) === LEGACY_DEFAULT_API_URL;
  const logins = getLogins();
  const legacyLogin = logins[LEGACY_DEFAULT_API_URL];
  const officialLogin = logins[DEFAULT_API_URL];
  const envSelectsLegacy =
    normalizeUrl(process.env.LYNXPROMPT_API_URL ?? "") === LEGACY_DEFAULT_API_URL;

  if (usesLegacyDefault || (legacyLogin && !envSelectsLegacy)) {
    if (legacyLogin) {
      logins[DEFAULT_API_URL] = officialLogin ?? legacyLogin;
      if (!envSelectsLegacy) delete logins[LEGACY_DEFAULT_API_URL];
    }

    config.store = {
      ...config.store,
      apiUrl: usesLegacyDefault ? DEFAULT_API_URL : savedUrl,
      ...(legacyLogin ? { tokens: logins } : {}),
    };

    if (!envSelectsLegacy && officialLogin && legacyLogin && officialLogin.token !== legacyLogin.token) {
      const officialAccount = officialLogin.user?.email ?? "another account";
      process.stderr.write(
        `LynxPrompt kept your login for ${DEFAULT_API_URL} (${officialAccount}). ` +
          `To switch accounts there, run 'LYNXPROMPT_API_URL=${DEFAULT_API_URL} lynxp logout', ` +
          `then 'LYNXPROMPT_API_URL=${DEFAULT_API_URL} lynxp login'.\n`
      );
    }
  }
}

function loginFor(apiUrl: string): StoredLogin | undefined {
  return getLogins()[normalizeUrl(apiUrl)];
}

// The saved URL can change while a command runs (another terminal). A caller
// that uses the URL and the login together reads the URL once and passes it.

export function getToken(apiUrl: string = getApiUrl()): string | undefined {
  // Environment variable takes precedence
  const envToken = process.env.LYNXPROMPT_TOKEN;
  if (envToken) {
    return envToken;
  }
  // Only the token issued by the current server is ever sent to it.
  return loginFor(apiUrl)?.token;
}

export function setToken(token: string, apiUrl: string = getApiUrl()): void {
  const logins = getLogins();
  logins[normalizeUrl(apiUrl)] = { token };
  setLogins(logins);
}

/**
 * The token saved by `lynxp login` for the current server. Used by logout to
 * revoke it there.
 */
export function getStoredCredentials():
  | { token: string; apiUrl: string; email?: string }
  | undefined {
  const apiUrl = normalizeUrl(getApiUrl());
  const login = getLogins()[apiUrl];
  if (!login) {
    return undefined;
  }
  return { token: login.token, apiUrl, email: login.user?.email };
}

/** Servers other than the current one that still hold a saved login. */
export function getOtherLoggedInUrls(): string[] {
  const current = normalizeUrl(getApiUrl());
  return Object.keys(getLogins()).filter((url) => url !== current);
}

/** Forget the login saved for the current server. Other servers keep theirs. */
export function clearToken(): void {
  const logins = getLogins();
  delete logins[normalizeUrl(getApiUrl())];
  setLogins(logins);
}

/** "both": blueprint and file may replace each other. "receive": the blueprint may only replace the file. */
export type ApprovedUse = "both" | "receive";

function approvalKey(blueprintId: string, file: string, use: ApprovedUse): string {
  return `${use === "receive" ? "receive " : ""}${normalizeUrl(getApiUrl())} ${blueprintId} ${file}`;
}

/** Whether the user already linked this blueprint and this file (an absolute path) for `use`. */
export function isFileApproved(blueprintId: string, file: string, use: ApprovedUse = "both"): boolean {
  const approved = config.get("approvedFiles") ?? [];
  return approved.includes(approvalKey(blueprintId, file, "both")) || approved.includes(approvalKey(blueprintId, file, use));
}

export function approveFile(blueprintId: string, file: string, use: ApprovedUse = "both"): void {
  if (isFileApproved(blueprintId, file, use)) return;
  config.set("approvedFiles", [...(config.get("approvedFiles") ?? []), approvalKey(blueprintId, file, use)]);
}

export function getApiUrl(): string {
  // Allow override via environment variable
  return normalizeUrl(process.env.LYNXPROMPT_API_URL || config.get("apiUrl"));
}

export function setApiUrl(url: string): void {
  config.set("apiUrl", url);
}

/** Go back to the hosted instance, the schema default. */
export function resetApiUrl(): string {
  config.reset("apiUrl");
  return config.get("apiUrl");
}

export function getUser(): User | undefined {
  return loginFor(getApiUrl())?.user;
}

/** Cache the account behind a server's saved login. */
export function setUser(user: User, apiUrl: string = getApiUrl()): void {
  const url = normalizeUrl(apiUrl);
  const logins = getLogins();
  if (!logins[url]) {
    // No saved login here (LYNXPROMPT_TOKEN, say): nothing to attach it to.
    return;
  }
  logins[url] = { ...logins[url], user };
  setLogins(logins);
}

export function isAuthenticated(): boolean {
  return !!getToken();
}

export function getConfigPath(): string {
  return config.path;
}
