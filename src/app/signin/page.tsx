import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Ended } from "@/components/controls";
import { Shell } from "@/components/shell";
import { ApproveLogin, MailedTo, SignInForm } from "@/components/sign-in";
import { Name, Notice, When } from "@/components/text";
import { sessionCookieName } from "@/lib/auth-cookies";
import { WAITING } from "@/lib/drafts";
import { count } from "@/lib/format";
import { explain, wasApproved } from "@/lib/problems";
import { safeCallbackUrl } from "@/lib/safe-callback-url";
import { ApiError } from "@/server/api/errors";
import { getCliLogin } from "@/server/cli-logins";
import { signupIsOpen } from "@/server/admin";
import { allCollections } from "@/server/lists";
import { one, shown, visitor } from "@/server/web";
import { LIMITS } from "../../../packages/core/src";
import { DraftsHere } from "./confirm/drafts";

const ERRORS: Record<string, string> = {
  EmailThrottled: `We already sent several links to this address. Check your inbox and spam folder, or try again in ${LIMITS.mailLinkMinutes} minutes.`,
  AddressNotVerified: "That account has no verified email address. Verify it with your sign-in provider first, then try again.",
  SignupClosed: "You have no account here, and this server does not accept new ones.",
  OAuthAccountNotLinked: "An account with this email address exists, but the address is not verified yet. Sign in once with an email link. After that, this way works too.",
  TooManyTries: "Too many tries from your network. Wait a minute, then try again. An email link that you already have still works then.",
  TurnstileFailed: "The human check failed. Try again.",
  Verification: `This link does not work. It was already used, its ${LIMITS.mailLinkMinutes} minutes are over, or a part of it is missing. Ask for a new one.`,
  EmailSignin: "The server could not send the email. Check the address, also its end, such as .com. If it is right, try again in a few minutes, or tell the operator.",
  Failed: "The server could not sign you in. Ask for a new link and try again. If this keeps happening, tell the operator.",
  OAuthCallback: "The sign-in was stopped before it ended. Try again.",
};

/**
 * Where the last try in this browser wanted to go, as Auth.js keeps it. Its page
 * after the mail does not say it. Files that wait for a sign-in are left out:
 * only the tab that they came from may name them.
 */
async function lastPlace(origin: string): Promise<string | undefined> {
  const value = (await cookies()).get(sessionCookieName().replace("session-token", "callback-url"))?.value;
  const place = value && safeCallbackUrl(value, origin);
  return place && !place.startsWith(WAITING) ? place : undefined;
}

export default async function SignIn({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const { rt, who, me } = await visitor();
  const { site, signIn } = rt;
  const login = one(query, "cli");
  const wanted = one(query, "to") ?? one(query, "callbackUrl");
  if (me && !login) redirect(safeCallbackUrl(wanted, rt.origin));

  if (login && me) {
    let asked: Awaited<ReturnType<typeof getCliLogin>> | undefined;
    /** Why nobody can decide about it any more. */
    let closed: unknown;
    try {
      asked = await getCliLogin(rt, who, login);
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "login_closed") await shown(Promise.reject(error));
      else closed = error.details?.reason;
    }
    if (asked && asked.status !== "pending") closed = asked.status;
    const places = (await allCollections(rt, who)).filter((c) => asked?.scope !== "collection" || c.id === asked.collectionId).map((c) => ({ id: c.id, name: c.name }));
    return (
      <Shell title="Sign in a terminal" current="signin" size="narrow">
        <h1>Sign in a terminal</h1>
        {!asked || closed ? <Notice tone={wasApproved(closed) ? "good" : "error"}>{explain("login_closed", { reason: closed })}</Notice> : (
          <>
            <p>Someone ran <code>lynxp login</code> or <code>lynxprompt login</code> and wants access to your account. Continue only if it was you.</p>
            <div className="table"><table><tbody>
              <tr><th scope="row">Machine</th><td><Name>{asked.machine}</Name></td></tr>
              <tr><th scope="row">Address</th><td className="mono">{asked.address}</td></tr>
              <tr><th scope="row">Asks to</th><td>{asked.role === "write" ? "read and save" : "read"} in {asked.scope === "all" ? "your whole library" : places[0] ? <Name>{places[0].name}</Name> : "a collection that is not yours"}, for {count(asked.expiresInDays, "day")}</td></tr>
              <tr><th scope="row">Ends</th><td><When at={asked.expiresAt} now={Date.now()} /></td></tr>
            </tbody></table></div>
            <ApproveLogin places={places} login={{ id: login, machine: asked.machine, role: asked.role as "read" | "write", scope: asked.scope, collectionId: asked.collectionId, expiresInDays: asked.expiresInDays }} />
          </>
        )}
      </Shell>
    );
  }

  const error = one(query, "error");
  const again = !!error || one(query, "again") !== undefined;
  const to = login ? `/signin?cli=${encodeURIComponent(login)}` : safeCallbackUrl(wanted ?? (again ? await lastPlace(rt.origin) : undefined), rt.origin);
  const ways = { mail: !!signIn.mail, github: !!signIn.github, google: !!signIn.google };
  const failed = `The sign-in did not work. Try again${Object.values(ways).filter(Boolean).length > 1 ? ", or use another way" : ""}.`;
  const agreed = [signIn.termsVersion && <a key="t" href="/terms">terms</a>, signIn.privacyVersion && <a key="p" href="/privacy">privacy notice</a>].filter(Boolean);
  if (one(query, "sent")) {
    const open = await signupIsOpen(rt, rt.db);
    return (
      <Shell title="Check your email" current="signin" size="narrow">
        <h1>Check your email</h1>
        <p><MailedTo link={open} />{open ? " Open it" : " If the address has an account here, there is a link in it. Open the link"} and press the button to sign in on that device. It works once, for {LIMITS.mailLinkMinutes} minutes.</p>
        <p className="muted">No email after a minute? Check your spam folder, or <a href="/signin?again=1">ask again</a>.</p>
      </Shell>
    );
  }
  return (
    <Shell title="Sign in" current="signin" size="narrow">
      <Ended />
      <h1>Sign in to {site.name}</h1>
      {error && <Notice tone="error">{Object.hasOwn(ERRORS, error) ? ERRORS[error] : failed}</Notice>}
      {login && <Notice title="A terminal is waiting for you"><p>Sign in first, then you see what it asks for.</p></Notice>}
      <p className="muted">{(await signupIsOpen(rt, rt.db)) ? "No password needed. Your first sign-in creates your account." : "No password needed. This server does not accept new accounts at the moment."}</p>
      <DraftsHere />
      {Object.values(ways).some(Boolean) ? <SignInForm ways={ways} to={to} again={again} siteKey={site.turnstileSiteKey} /> : <Notice tone="error">This server has no way to sign in yet. The operator has to set one up.</Notice>}
      {agreed.length > 0 && <p className="muted small">By signing in you agree to the {agreed[0]}{agreed[1] && <> and the {agreed[1]}</>}.</p>}
    </Shell>
  );
}
