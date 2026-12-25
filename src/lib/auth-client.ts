import { api, NOBODY, otherAccount, pageAccount, Refusal } from "./api";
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

const sessionIsOver = async (): Promise<boolean> => !Object.keys((await (await fetch("/api/auth/session", { cache: "no-store" })).json()) ?? {}).length;

/** The step after which the session of this page was over, and the one of which nobody knows that yet. */
let over = "";
let unsure = "";

/**
 * Ends the session with `end`, takes the drafts of its account out of this
 * browser, and goes to `to`. The drafts go only when the server says that the
 * session is over, also when the answer to `end` got lost. When the browser does
 * not let go of them, the next try is about them alone.
 */
async function endSession(name: "out" | "everywhere" | "delete", end: () => Promise<unknown>, to: string): Promise<void> {
  // Before the first request: the drafts are those of this account, whoever signs in meanwhile
  const account = pageAccount() ?? NOBODY;
  const step = `${name} ${account}`;
  // Somebody can have signed in again since, and that session has to end too
  if (over !== step || !(await sessionIsOver().catch(() => true))) {
    over = "";
    let why: unknown = null;
    try {
      await end();
    } catch (problem) {
      const code = problem instanceof Refusal ? problem.code : "";
      // The try before this one can have worked although nobody heard of it. Then there is no session to ask with
      if (code !== "offline" && code !== "unclear" && !(code === "invalid_credential" && unsure === step)) throw problem;
      why = problem;
    }
    unsure = step;
    const ended = await sessionIsOver().catch(() => { throw why ?? new Refusal("offline"); });
    unsure = "";
    if (!ended) throw why ?? new Refusal("still_signed_in");
    over = step;
  }
  await forgetDrafts(account).catch(() => { throw new Refusal("drafts_left"); });
  location.assign(to);
}

export const signOut = () => endSession("out", () => post("signout", { callbackUrl: `${location.origin}/` }), "/");
export const signOutEverywhere = () => endSession("everywhere", () => api("DELETE", "/me/sessions"), "/signin");
/** `confirm` is what the person typed to go on. */
export const deleteAccount = (confirm: string) => endSession("delete", () => api("POST", "/me/delete", { json: { confirm } }), "/");
