import { Refusal } from "./api";
import { forgetDrafts } from "./drafts";

// The steps of Auth.js that a page starts. It answers with the next address.

async function post(path: string, form: Record<string, string>): Promise<string> {
  try {
    const { csrfToken } = await (await fetch("/api/auth/csrf", { cache: "no-store" })).json();
    const response = await fetch(`/api/auth/${path}`, { method: "POST", body: new URLSearchParams({ ...form, csrfToken, json: "true" }) });
    const { url } = await response.json();
    if (typeof url !== "string") throw new Error("no address");
    return url;
  } catch {
    throw new Refusal("offline");
  }
}

/** `to` is a path of this server. Goes on to the provider, or to the page that says that the mail is out. */
export async function startSignIn(provider: "email" | "github" | "google", to: string, more: Record<string, string> = {}): Promise<void> {
  const next = await post(`signin/${provider}`, { callbackUrl: new URL(to, location.origin).toString(), ...more });
  location.assign(next);
}

/** The drafts of this browser go only when the server says that the session is over. */
export async function signOut(): Promise<void> {
  await post("signout", { callbackUrl: `${location.origin}/` });
  const session = await fetch("/api/auth/session", { cache: "no-store" }).then((answer) => answer.json()).catch(() => { throw new Refusal("offline"); });
  if (session && Object.keys(session).length) throw new Refusal("still_signed_in");
  await forgetDrafts();
  location.assign("/");
}
