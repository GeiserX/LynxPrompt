// @vitest-environment node
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import NextAuth from "next-auth";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import contract from "../../spec/database.json";
import { LIMITS } from "../../packages/core/src";
import { sha256 } from "@/server/access";
import { forgetRates } from "@/server/rate";
import type { Runtime } from "@/server/runtime";
import { signInOptions, takeStep } from "@/server/sign-in";
import ConfirmPage from "@/app/signin/confirm/page";
import { Browser, formOf } from "./browser";
import { base, dropDatabases } from "./databases";
import { mailbox } from "./mailbox";
import { call, endWorld, ORIGIN, person, signIn, token, world } from "./world";

// The page needs the real one
vi.unmock("next/navigation");

describe.runIf(base)("the sign-in", () => {
  let rt: Runtime;
  let app: Server;
  let hosts: Server;
  let box: Awaited<ReturnType<typeof mailbox>>;
  let at: string;
  let log: ReturnType<typeof vi.spyOn>;
  // Who signs in at the stand-in for the providers
  let hub: { id: number; name: string | null; login: string; email: string | null; mails: { email: string; primary: boolean; verified: boolean }[] };
  let goog: { sub: string; name?: string; email: string; email_verified: boolean };
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });

  beforeAll(async () => {
    box = await mailbox();
    hosts = createServer((req, res) => {
      const say = (value: unknown) => res.setHeader("content-type", "application/json").end(JSON.stringify(value));
      const own = `http://127.0.0.1:${(hosts.address() as AddressInfo).port}`;
      if (req.url === "/token") {
        const now = Math.floor(Date.now() / 1000);
        const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
        const text = `${part({ alg: "RS256", kid: "one" })}.${part({ iss: own, aud: "google-id", iat: now, exp: now + 60, ...goog })}`;
        return say({ access_token: "provider-access", token_type: "bearer", id_token: `${text}.${sign("RSA-SHA256", Buffer.from(text), keys.privateKey).toString("base64url")}` });
      }
      if (req.url === "/hub-token") return say({ access_token: "provider-access", token_type: "bearer", scope: "user:email" });
      if (req.url === "/user") return say({ ...hub, mails: undefined });
      if (req.url === "/user/emails") return say(hub.mails);
      if (req.url === "/keys") return say({ keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "one", alg: "RS256", use: "sig" }] });
      return say({ issuer: own, authorization_endpoint: `${own}/authorize`, token_endpoint: `${own}/token`, jwks_uri: `${own}/keys` });
    });
    await new Promise<void>((done) => hosts.listen(0, "127.0.0.1", done));
    const own = `http://127.0.0.1:${(hosts.address() as AddressInfo).port}`;

    rt = await world("signin", {
      SMTP_HOST: "127.0.0.1", SMTP_PORT: `${box.port}`, SMTP_FROM: "noreply@example.com",
      ENABLE_GITHUB_OAUTH: "true", GITHUB_CLIENT_ID: "hub-id", GITHUB_CLIENT_SECRET: "x", ENABLE_GOOGLE_OAUTH: "true", GOOGLE_CLIENT_ID: "google-id", GOOGLE_CLIENT_SECRET: "x",
    });

    // The route of the app hands requests on like this. In the image, the smoke test takes the route itself.
    app = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const headers = new Headers(Object.entries(req.headers).map(([k, v]) => [k, String(v)] as [string, string]));
      const step = await takeStep(rt, new NextRequest(new URL(req.url!, ORIGIN), { method: req.method, headers, body: req.method === "POST" ? Buffer.concat(chunks) : undefined }));
      if (step instanceof Response) return void res.writeHead(step.status, Object.fromEntries(step.headers)).end(await step.text());
      const [taken, options] = step;
      const url = new URL(taken.url);
      for (const p of options.providers as any[]) {
        if (p.id === "github") Object.assign(p.options, { token: `${own}/hub-token`, userinfo: { ...p.options.userinfo, url: `${own}/user` } });
        if (p.id === "google") p.options.wellKnown = `${own}/.well-known`;
      }
      const cookies = Object.fromEntries((req.headers.cookie ?? "").split("; ").filter(Boolean).map((c) => [c.slice(0, c.indexOf("=")), decodeURIComponent(c.slice(c.indexOf("=") + 1))]));
      Object.assign(req, { cookies, query: { ...Object.fromEntries(url.searchParams), nextauth: url.pathname.replace("/api/auth/", "").split("/") }, body: Object.fromEntries(new URLSearchParams(await taken.text())) });
      const send = (value: unknown) => res.end(typeof value === "string" ? value : JSON.stringify(value));
      Object.assign(res, { status: (code: number) => Object.assign(res, { statusCode: code }), json: send, send });
      await NextAuth(req as any, res as any, options);
    });
    await new Promise<void>((done) => app.listen(0, "127.0.0.1", done));
    at = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  }, 60_000);
  afterAll(async () => {
    app?.close();
    hosts?.close();
    await box?.close();
    await endWorld(rt);
    await dropDatabases();
  }, 60_000);

  beforeEach(async () => {
    forgetRates();
    await rt.db.instance.updateMany({ data: { signupOpen: true } });
    log = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = Math.floor(Math.random() * 1e9);
    hub = { id, name: "Hub Person", login: `hub-${id}`, email: `shown-${id}@example.com`, mails: [{ email: `Hub-${id}@example.com`, primary: true, verified: true }] };
    goog = { sub: `${id}`, name: "Goo Person", email: `goo-${id}@example.com`, email_verified: true };
    return () => log.mockRestore();
  });

  const someone = () => `${randomUUID()}@example.com`;
  async function byMail(email: string, browser = new Browser(at)) {
    const asked = await browser.start("email", { email });
    expect(asked.to).toBe(`${ORIGIN}/signin?sent=1`);
    return { browser, link: box.link(email.trim().toLowerCase()) };
  }
  /** The page that a mail link opens. */
  const page = async (link: string) => renderToStaticMarkup(await ConfirmPage({ searchParams: Promise.resolve(Object.fromEntries(new URL(link).searchParams)) }));
  /** Opens a mail link, and presses the button. */
  async function follow(browser: Browser, link: string) {
    const { action, fields } = formOf(await page(link));
    return browser.go(action, fields);
  }
  async function byProvider(name: "github" | "google", browser = new Browser(at)) {
    const { to } = await browser.start(name);
    const state = new URL(to).searchParams.get("state")!;
    const done = await browser.go(`${ORIGIN}/api/auth/callback/${name}?code=c&state=${state}`);
    return { browser, to: done.to };
  }
  const accountOf = (email: string) => rt.db.user.findUnique({ where: { email }, include: { collections: true, accounts: true, sessions: true } });

  it("makes one account with one personal collection when the first two sign-ins of an address run together", async () => {
    const email = someone();
    const links = [await byMail(email), await byMail(email)];
    const ends = await Promise.all(links.map(({ browser, link }) => follow(browser, link!)));
    expect(ends.map((end) => end.to)).toEqual([`${ORIGIN}/library`, `${ORIGIN}/library`]);
    const people = await Promise.all(links.map(async ({ browser }) => (await call(browser.session, "GET", "/me")).body.account.id));
    expect(people[0]).toBe(people[1]);
    expect(await rt.db.user.count({ where: { email } })).toBe(1);
    expect((await accountOf(email))!.collections.filter((c) => c.isPersonal)).toHaveLength(1);
    expect(await rt.db.user.count({ where: { collections: { none: { isPersonal: true } } } })).toBe(0);
  });

  it("makes an account by a mail link, with one personal collection", async () => {
    const email = someone();
    const { browser, link } = await byMail(` ${email.toUpperCase()} `);
    expect(await accountOf(email)).toBeNull();
    expect((await follow(browser, link!)).to).toBe(`${ORIGIN}/library`);
    const me = await call(browser.session, "GET", "/me");
    expect(me.body.account).toMatchObject({ email, role: "user", canPublish: false });
    const user = (await accountOf(email))!;
    expect(user.collections).toMatchObject([{ name: "Personal", isPersonal: true, visibility: "private" }]);
    expect(user.emailVerified).not.toBeNull();
    expect(user.lastLoginAt).not.toBeNull();
    expect(user.termsAcceptedAt).toBeNull();
    // The second time it is the same account
    const again = await byMail(email);
    await follow(again.browser, again.link!);
    expect((await call(again.browser.session, "GET", "/me")).body.account.id).toBe(user.id);
  });

  it("a link works once, for its time, and for its address", async () => {
    const email = someone();
    const { link } = await byMail(email);
    const tries = await Promise.all([1, 2, 3, 4].map(() => follow(new Browser(at), link!)));
    expect(tries.filter((t) => t.to === `${ORIGIN}/library`)).toHaveLength(1);
    expect(tries.filter((t) => t.to.endsWith("/signin?error=Verification"))).toHaveLength(3);

    const second = await byMail(email);
    const row = await rt.db.verificationToken.findFirstOrThrow({ where: { identifier: email } });
    expect(Math.round((row.expires.getTime() - Date.now()) / 60_000)).toBe(LIMITS.mailLinkMinutes);
    const other = new URL(second.link!);
    other.searchParams.set("email", someone());
    expect((await follow(second.browser, other.toString())).to).toContain("error=Verification");
    await rt.db.verificationToken.updateMany({ where: { identifier: email }, data: { expires: new Date(1) } });
    expect((await follow(second.browser, second.link!)).to).toContain("error=Verification");
  });

  it("opening a mail link signs nobody in and leaves it as good as new", async () => {
    const { link } = await byMail(someone());
    expect(link).toContain(`${ORIGIN}/signin/confirm?`);
    expect(await page(link!)).toContain("Sign in</button>");
    const { action, fields } = formOf(await page(link!));
    expect(fields).toEqual(Object.fromEntries(new URL(link!).searchParams));
    const query = new URLSearchParams(fields);
    const browser = new Browser(at);
    const other = await person(rt);
    browser.jar.set("next-auth.session-token", other.session.cookie!);
    const tries = [
      browser.go(`${action}?${query}`),
      ...["https://example.com", `${ORIGIN}.example.com`, "null", ""].map((origin) => browser.go(action, fields, origin)),
      // The address of a form is not where its fields go
      browser.go(`${action}?${query}`, { json: "true" }),
    ];
    for (const { to } of await Promise.all(tries)) expect(to).toBe(`${ORIGIN}/signin?error=Verification`);
    expect(browser.session).toEqual(other.session);
    expect((await call(other.session, "GET", "/me")).body.account.id).toBe(other.id);
    expect((await follow(browser, link!)).to).toBe(`${ORIGIN}/library`);
    expect((await call(browser.session, "GET", "/me")).body.account.id).not.toBe(other.id);
  });

  it("the page of a mail link shows the address as text, and needs a whole link", async () => {
    const html = await page(`${ORIGIN}/signin/confirm?token=t&email=${encodeURIComponent('"><script>x</script>@example.com')}`);
    expect(html).not.toContain("<script>");
    expect(formOf(html).fields).toEqual({ token: "t", email: '"><script>x</script>@example.com' });
    for (const query of ["", "?token=t", "?email=a@example.com"]) await expect(page(`${ORIGIN}/signin/confirm${query}`)).rejects.toThrow("NEXT_REDIRECT");
  });

  it("keeps the session and the link only as hashes", async () => {
    const email = someone();
    const { browser, link } = await byMail(email);
    const token = new URL(link!).searchParams.get("token")!;
    const [{ tokenHash }] = await rt.db.verificationToken.findMany({ where: { identifier: email } });
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).not.toBe(token);
    await follow(browser, link!);
    const { cookie } = browser.session;
    expect(cookie).toMatch(/^[0-9a-f]{64}$/);
    expect((await accountOf(email))!.sessions.map((s) => s.tokenHash)).toEqual([sha256(cookie!)]);
    for (const table of Object.keys(contract.tables)) {
      const { rows } = await rt.pool.query(`SELECT t::text AS row FROM "${table}" t`);
      for (const { row } of rows) for (const secret of [cookie!, token]) expect(row, table).not.toContain(secret);
    }
  });

  it("signs out in the database too", async () => {
    const { browser, link } = await byMail(someone());
    await follow(browser, link!);
    const old = browser.session;
    expect((await browser.go(`${ORIGIN}/api/auth/session`)).body.user).not.toHaveProperty("role");
    const { body } = await browser.go(`${ORIGIN}/api/auth/csrf`);
    const out = (account?: string, more = {}) => browser.go(`${ORIGIN}/api/auth/signout`, { csrfToken: body.csrfToken, json: "true" }, ORIGIN, { ...(account ? { "x-for-account": account } : {}), ...more });
    expect((await out()).body.error).toBe("invalid_request");
    // The page of somebody who used this browser before
    expect((await out("another")).body.error).toBe("other_account");
    const { account } = (await call(old, "GET", "/me")).body;
    // It is the session of the cookie that ends, so no other credential speaks for it
    const other = await person(rt);
    const { bearer } = await token(rt, other.id, "write");
    for (const authorization of [`Bearer ${bearer}`, "Bearer lp_wrong", "Basic wrong"]) {
      expect((await out(other.id, { authorization })).body.error, authorization).toBe("other_account");
      expect((await out(undefined, { authorization })).body.error, authorization).toBe("invalid_request");
    }
    expect((await call(old, "GET", "/me")).error).toBeUndefined();
    await out(account.id);
    expect(browser.session.cookie).toBeUndefined();
    expect((await call(old, "GET", "/me")).error).toBe("invalid_credential");
  });

  it("sends an address only a few links, and does not say who has an account", async () => {
    const known = await person(rt);
    for (const email of [someone(), known.email]) {
      for (let i = 0; i < LIMITS.mailLinksPerAddress; i++) await byMail(email);
      expect((await new Browser(at).start("email", { email })).to).toBe(`${ORIGIN}/signin?error=EmailThrottled`);
      expect(box.mails.filter((m) => m.to === email)).toHaveLength(LIMITS.mailLinksPerAddress);
    }
  });

  it("closed sign-up takes nobody new, and tells only the address", async () => {
    const known = await person(rt);
    const early = await byMail(someone());
    await rt.db.instance.updateMany({ data: { signupOpen: false } });
    const email = someone();
    // The page gets the same answer for both. The mail has no link, and says why.
    expect((await byMail(email)).link).toBeUndefined();
    expect(box.mails.at(-1)!.text).toContain("There is no account for it");
    const { browser, link } = await byMail(known.email);
    expect((await follow(browser, link!)).to).toBe(`${ORIGIN}/library`);
    expect((await follow(early.browser, early.link!)).to).toBe(`${ORIGIN}/signin?error=SignupClosed`);
    expect((await byProvider("github")).to).toBe(`${ORIGIN}/signin?error=SignupClosed`);
    rt.signupClosedByOperator = true;
    await rt.db.instance.updateMany({ data: { signupOpen: true } });
    try {
      expect((await byProvider("google")).to).toBe(`${ORIGIN}/signin?error=SignupClosed`);
    } finally {
      rt.signupClosedByOperator = false;
    }
    expect(await accountOf(email)).toBeNull();
    expect(await accountOf(hub.mails[0].email.toLowerCase())).toBeNull();
  });

  it("makes an account from GitHub with the verified primary address, and keeps no token of it", async () => {
    const { browser, to } = await byProvider("github");
    expect(to).toBe(`${ORIGIN}/library`);
    const email = hub.mails[0].email.toLowerCase();
    const user = (await accountOf(email))!;
    expect(user).toMatchObject({ name: "Hub Person", collections: [{ isPersonal: true }] });
    expect(user.accounts).toEqual([expect.objectContaining({ provider: "github", providerAccountId: `${hub.id}`, providerEmail: email, providerUsername: hub.login })]);
    expect((await call(browser.session, "GET", "/me")).body.account.email).toBe(email);
    const { rows } = await rt.pool.query(`SELECT a::text AS row FROM "Account" a UNION ALL SELECT u::text FROM "User" u`);
    for (const { row } of rows) expect(row).not.toMatch(/provider-access|shown-/);
  });

  it("does not take an address that the provider has not verified", async () => {
    const victim = await person(rt);
    const cases: [() => void, "github" | "google"][] = [
      [() => (hub.mails = [{ email: victim.email, primary: true, verified: false }]), "github"],
      [() => (hub.mails = [{ email: victim.email, primary: false, verified: true }]), "github"],
      [() => { hub.email = victim.email; hub.mails = []; }, "github"],
      [() => (goog = { ...goog, email: victim.email, email_verified: false }), "google"],
    ];
    for (const [set, provider] of cases) {
      set();
      const { browser, to } = await byProvider(provider);
      expect(to).toBe(`${ORIGIN}/signin?error=AddressNotVerified`);
      expect(browser.session.cookie).toBeUndefined();
    }
    expect((await accountOf(victim.email))!.accounts).toEqual([]);
  });

  it("links by address only when both sides have verified it", async () => {
    const [mine, unverified] = [await person(rt), await person(rt)];
    await rt.db.user.update({ where: { id: unverified.id }, data: { emailVerified: null } });
    goog.email = unverified.email;
    expect((await byProvider("google")).to).toBe(`${ORIGIN}/signin?error=OAuthAccountNotLinked`);
    goog.email = mine.email;
    const { browser, to } = await byProvider("google");
    expect(to).toBe(`${ORIGIN}/library`);
    expect((await call(browser.session, "GET", "/me")).body.account.id).toBe(mine.id);

    // From now on the linked account is the way in, whatever becomes of the address
    goog = { ...goog, email: someone(), email_verified: false };
    const later = await byProvider("google");
    expect((await call(later.browser.session, "GET", "/me")).body.account.id).toBe(mine.id);
  });

  it("comes back only to its own pages, and with its own state", async () => {
    const browser = new Browser(at);
    const { link } = await byMail(someone(), browser);
    const away = new URL(link!);
    away.searchParams.set("callbackUrl", "https://example.com/");
    const { to } = await follow(browser, away.toString());
    expect(to).toBe(`${ORIGIN}/`);
    // An address that is none signs in all the same, and leads to the start page
    for (const odd of ["not-a-valid-url", "http://[invalid", "//example.com/a", `${ORIGIN}//example.com`]) {
      const again = await byMail(someone());
      const bent = new URL(again.link!);
      bent.searchParams.set("callbackUrl", odd);
      const done = await follow(again.browser, bent.toString());
      expect([done.status, done.to], odd).toEqual([302, `${ORIGIN}/`]);
      expect(again.browser.session.cookie, odd).toBeTruthy();
      const { status } = await new Browser(at).start("github", { callbackUrl: odd });
      expect(status, odd).toBeLessThan(500);
    }
    const other = new Browser(at);
    await other.start("github");
    expect((await other.go(`${ORIGIN}/api/auth/callback/github?code=c&state=made-up`)).to).toMatch(/^http:\/\/localhost:3000\/signin\?.*error=OAuthCallback$/);
    expect(other.session.cookie).toBeUndefined();
  });

  it("a provider signs in its own account, whatever session the browser still has", async () => {
    const [first, second] = [await person(rt), await person(rt)];
    for (const session of ["live", "over"] as const) {
      for (const linked of [false, true]) {
        const browser = new Browser(at);
        const old = await signIn(rt, first.id);
        if (session === "over") await rt.db.session.updateMany({ where: { tokenHash: sha256(old.cookie!) }, data: { expires: new Date(Date.now() - 1000), createdAt: new Date(0) } });
        browser.jar.set("next-auth.session-token", old.cookie!);
        goog.email = second.email;
        const { to } = await byProvider("google", browser);
        const where = `${session}, ${linked ? "linked" : "new"}`;
        expect(to, where).toBe(`${ORIGIN}/library`);
        expect(browser.session.cookie, where).not.toBe(old.cookie);
        expect((await call(browser.session, "GET", "/me")).body.account.id, where).toBe(second.id);
      }
      await rt.db.account.deleteMany({ where: { userId: second.id } });
    }
    expect((await accountOf(first.email))!.accounts).toEqual([]);
    // The own account gets a new session too, with the date of this sign-in
    const browser = new Browser(at);
    goog = { ...goog, sub: `${goog.sub}1`, email: first.email };
    await byProvider("google", browser);
    const { cookie } = browser.session;
    await rt.db.user.update({ where: { id: first.id }, data: { lastLoginAt: null } });
    await byProvider("google", browser);
    expect(browser.session.cookie).not.toBe(cookie);
    expect((await accountOf(first.email))!.lastLoginAt).not.toBeNull();
  });

  it("knows no session that is over", async () => {
    const who = await person(rt);
    await rt.db.session.updateMany({ where: { userId: who.id }, data: { expires: new Date(Date.now() - 1000), createdAt: new Date(0) } });
    expect(await signInOptions(rt).adapter!.getSessionAndUser!(who.session.cookie!)).toBeNull();
  });

  it("keeps what a sign-in agrees to, on a server that has terms", async () => {
    const who = await person(rt);
    Object.assign(rt.signIn, { termsVersion: "2", privacyVersion: "7" });
    try {
      const ahead = new Date(Date.now() + 60_000);
      await rt.db.user.update({ where: { id: who.id }, data: { updatedAt: ahead } });
      const first = await byMail(who.email);
      await follow(first.browser, first.link!);
      const user = (await accountOf(who.email))!;
      expect(user.updatedAt.getTime()).toBe(ahead.getTime() + 1);
      expect(user).toMatchObject({ termsVersion: "2", privacyVersion: "7" });
      rt.signIn.termsVersion = "3";
      const second = await byMail(who.email);
      await follow(second.browser, second.link!);
      const now = (await accountOf(who.email))!;
      expect(now.termsVersion).toBe("3");
      expect(now.termsAcceptedAt!.getTime()).toBeGreaterThan(user.termsAcceptedAt!.getTime());
      expect(now.privacyAcceptedAt).toEqual(user.privacyAcceptedAt);
    } finally {
      Object.assign(rt.signIn, { termsVersion: undefined, privacyVersion: undefined });
    }
  });

  it("limits the steps of one network address", async () => {
    const browser = new Browser(at, "192.0.2.77");
    const seen: string[] = [];
    for (let i = 0; i <= LIMITS.signInsPerMinute; i++) seen.push((await browser.go(`${ORIGIN}/api/auth/callback/email?token=x&email=a@example.com`)).to);
    const page = (error: string) => `${ORIGIN}/signin?error=${error}`;
    expect(seen).toEqual([...Array(LIMITS.signInsPerMinute).fill(page("Verification")), page("TooManyTries")]);
    const asked = await browser.start("email", { email: someone() });
    expect([asked.status, asked.to]).toEqual([429, `${ORIGIN}/signin?error=TooManyTries`]);
    expect((await browser.go(`${ORIGIN}/api/auth/session`)).status).toBe(200);
    expect((await byMail(someone())).link).toBeDefined();
  });

  it("sends no mail before Turnstile has said yes", async () => {
    const real = globalThis.fetch;
    let success = false;
    rt.signIn.turnstileSecret = "the-secret";
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (!String(url).startsWith("https://challenges.cloudflare.com/")) return real(url, init);
      asked.push(String(init.body));
      return Response.json({ success });
    });
    try {
      const email = someone();
      for (const more of [{}, { turnstileToken: "" }, { turnstileToken: "bad" }] as Record<string, string>[]) {
        const answer = await new Browser(at).start("email", { email, ...more });
        expect([answer.status, answer.to]).toEqual([403, `${ORIGIN}/signin?error=TurnstileFailed`]);
      }
      expect(box.link(email)).toBeUndefined();
      success = true;
      expect((await new Browser(at).start("email", { email, turnstileToken: "good" })).to).toBe(`${ORIGIN}/signin?sent=1`);
      expect(box.link(email)).toBeDefined();
      expect(asked).toEqual(["secret=the-secret&response=bad", "secret=the-secret&response=good"]);
    } finally {
      rt.signIn.turnstileSecret = undefined;
      vi.unstubAllGlobals();
    }
  });

  it("logs no address, token or answer of a provider", async () => {
    const email = someone();
    const { browser, link } = await byMail(email);
    const { mail } = rt.signIn;
    rt.signIn.mail = { ...mail!, server: { ...mail!.server, port: 1 } };
    expect((await browser.start("email", { email })).to).toContain("error=EmailSignin");
    rt.signIn.mail = mail;
    await browser.go(`${ORIGIN}/api/auth/callback/github?error=${email}&error_description=${email}`);
    vi.spyOn(rt.db.user, "findUnique").mockRejectedValueOnce(new Error(`row of ${email}`));
    const failed = await follow(browser, link!);
    expect(failed.to).not.toContain(encodeURIComponent(email));
    const lines = log.mock.calls.flat().join("\n");
    expect(lines).toContain("sign-in SIGNIN_EMAIL_ERROR");
    expect(lines).not.toContain(email.split("@")[0]);
    expect(lines).not.toContain(new URL(link!).searchParams.get("token"));
  });
});
