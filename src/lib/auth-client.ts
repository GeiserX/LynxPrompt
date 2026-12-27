import { api, inTime, NOBODY, otherAccount, pageAccount, Refusal } from "./api";
import { afterSignIn, forgetDrafts } from "./drafts";

// The steps of Auth.js that a page starts. It answers with the next address.

/** What this page leaves for the next one in this tab. No address holds it, and it is read once. */
type Left = "ended" | "mailed" | "typed";
function leave(what: Left, text: string): void {
  try { sessionStorage.setItem(what, text); } catch { /* The next page says less then */ }
}
export function take(what: Left): string | null {
  try {
    const text = sessionStorage.getItem(what);
    sessionStorage.removeItem(what);
    return text;
  } catch {
    return null;
  }
}

async function post(path: string, form: Record<string, string>): Promise<string> {
  // A page of one account signs no other one out
  const account = path === "signout" ? pageAccount() : undefined;
  const signal = inTime();
  let answer: { url?: unknown; error?: unknown };
  try {
    const { csrfToken } = await (await fetch("/api/auth/csrf", { cache: "no-store", signal })).json();
    const response = await fetch(`/api/auth/${path}`, { method: "POST", headers: account ? { "X-For-Account": account } : {}, body: new URLSearchParams({ ...form, csrfToken, json: "true" }), signal });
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
  // Only when the mail is out. Otherwise the form comes back, and so does what was typed into it
  if (more.email) leave(next.includes("/verify-request?") ? "mailed" : "typed", more.email);
  location.assign(next);
}

const sessionIsOver = async (): Promise<boolean> => {
  const session = await fetch("/api/auth/session", { cache: "no-store", signal: inTime() }).then((answer) => answer.json()).catch(() => { throw new Refusal("offline"); });
  return !Object.keys(session ?? {}).length;
};

/** The step after which the session of this page was over. `doubt`: nobody heard whether the server did the rest of it. */
let over: { step: string; doubt: Refusal | null } | null = null;
/** The step that went out while nobody knew whether the session was over. */
let unsure: { step: string; why: Refusal | null } | null = null;

export type Ending = "out" | "everywhere" | "delete";
/**
 * Ends the session with `end`, takes the drafts of its account out of this
 * browser, and goes to `to`. The drafts go only when the server says that the
 * session is over, also when the answer to `end` got lost. When the browser does
 * not let go of them, the next try is about them alone.
 *
 * A session that is over is all that a sign-out wants. It does not prove that an
 * account was deleted or that other browsers were signed out: this one can have
 * ended by itself. Then the page stays, and says that it is not clear.
 */
async function endSession(name: Ending, end: () => Promise<unknown>, to: string): Promise<void> {
  // Before the first request: the drafts are those of this account, whoever signs in meanwhile
  const account = pageAccount() ?? NOBODY;
  const step = `${name} ${account}`;
  let done = over;
  // Somebody can have signed in again since, and that session has to end too
  if (done?.step !== step || !(await sessionIsOver())) {
    over = null;
    let why: Refusal | null = null;
    try {
      await end();
    } catch (problem) {
      if (!(problem instanceof Refusal)) throw problem;
      if (problem.code === "offline" || problem.code === "unclear") why = problem;
      // The try before this one ended the session, although nobody heard of it. So there is none to ask with
      else if (problem.code === "invalid_credential" && unsure?.step === step) why = unsure.why;
      else throw problem;
    }
    unsure = { step, why };
    const ended = await sessionIsOver().catch((problem) => { throw why ?? problem; });
    unsure = null;
    if (!ended) throw why ?? new Refusal("still_signed_in");
    over = done = { step, doubt: name === "out" ? null : why };
  }
  await forgetDrafts(account).catch(() => { throw new Refusal("drafts_left"); });
  if (done.doubt) throw done.doubt;
  leave("ended", name);
  location.assign(to);
}

const LOST = "The server's answer got lost, so it is not clear whether";
export const signOut = () => endSession("out", () => post("signout", { callbackUrl: `${location.origin}/` }), "/");
export const signOutEverywhere = () =>
  endSession("everywhere", () => api("DELETE", "/me/sessions", { unclear: `${LOST} the other browsers were signed out. Reload this page, sign in if it asks you to, and do it again.` }), "/signin");
/** `confirm` is the address, which the person typed to go on. */
export const deleteAccount = (confirm: string) =>
  endSession("delete", () => api("POST", "/me/delete", { json: { confirm }, unclear: `${LOST} your account was deleted. Reload this page and try to sign in. If your items are still there, delete the account again. If it was deleted, signing in can create a new, empty account.` }), "/");
