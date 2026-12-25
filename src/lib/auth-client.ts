import { otherAccount, pageAccount, Refusal } from "./api";
import { afterSignIn, forgetDrafts } from "./drafts";

// The steps of Auth.js that a page starts. It answers with the next address.

async function post(path: string, form: Record<string, string>): Promise<string> {
  // A page of one account signs no other one out
  const account = path === "signout" ? pageAccount() : undefined;
  let answer: { url?: unknown; error?: unknown };
  try {
    const { csrfToken } = await (await fetch("/api/auth/csrf", { cache: "no-store" })).json();
    const response = await fetch(`/api/auth/${path}`, { method: "POST", headers: account ? { "X-For-Account": account } : {}, body: new URLSearchParams({ ...form, csrfToken, json: "true" }) });
    answer = await response.json();
  } catch {
    throw new Refusal("offline");
  }
  if (answer.error === "other_account") throw await otherAccount();
  if (typeof answer.url !== "string") throw new Refusal("offline");
  return answer.url;
}

/**
 * `to` is a path of this server. Goes on to the provider, or to the page that
 * says that the mail is out. `again` is for a sign-in that did not work before.
 */
export async function startSignIn(provider: "email" | "github" | "google", to: string, again: boolean, more: Record<string, string> = {}): Promise<void> {
  const next = await post(`signin/${provider}`, { callbackUrl: new URL(afterSignIn(to, again), location.origin).toString(), ...more });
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
