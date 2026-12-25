// @vitest-environment node
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import NextAuth from "next-auth";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import contract from "../../spec/database.json";
import { LIMITS } from "../../packages/core/src";
import { sha256 } from "@/server/access";
import { forgetRates } from "@/server/rate";
import type { Runtime } from "@/server/runtime";
import { signInOptions, stepRefused } from "@/server/sign-in";
import { base, dropDatabases } from "./databases";
import { mailbox } from "./mailbox";
import { call, endWorld, ORIGIN, person, world } from "./world";

/** One browser: it keeps cookies and follows only the steps of Auth.js itself. */
class Browser {
  jar = new Map<string, string>();
  constructor(private readonly server: string, readonly address = "192.0.2.10") {}
  async go(url: string, form?: Record<string, string>): Promise<{ status: number; to: string; body: any }> {
    const response = await fetch(url.replace(ORIGIN, this.server), {
      method: form ? "POST" : "GET", redirect: "manual", body: form && new URLSearchParams(form),
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), "x-forwarded-for": this.address },
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...more] = line.split("; ");
      const at = pair.indexOf("=");
      if (!pair.slice(at + 1) || more.includes("Max-Age=0")) this.jar.delete(pair.slice(0, at));
      else this.jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
    const text = await response.text();
    const body = text.startsWith("{") ? JSON.parse(text) : text;
    const next = response.headers.get("location") ?? body.url;
    const to = next ? new URL(next, ORIGIN).toString() : "";
    if (/\/api\/auth\/(error|verify-request|signin\?)/.test(to)) return this.go(to);
    return { status: response.status, to, body };
  }
  async start(provider: string, more: Record<string, string> = {}) {
    const { body } = await this.go(`${ORIGIN}/api/auth/csrf`);
    return this.go(`${ORIGIN}/api/auth/signin/${provider}`, { csrfToken: body.csrfToken, json: "true", callbackUrl: `${ORIGIN}/library`, ...more });
  }
  get session() {
    return { cookie: this.jar.get("next-auth.session-token") };
  }
}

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
      const body = Buffer.concat(chunks);
      const url = new URL(req.url!, ORIGIN);
      const headers = new Headers(Object.entries(req.headers).map(([k, v]) => [k, String(v)] as [string, string]));
      const refused = await stepRefused(rt, new Request(url, { method: req.method, headers, body: req.method === "POST" ? body : undefined }));
      if (refused) return void res.writeHead(refused.status, Object.fromEntries(refused.headers)).end(await refused.text());
      const options = signInOptions(rt);
      for (const p of options.providers as any[]) {
        if (p.id === "github") Object.assign(p.options, { token: `${own}/hub-token`, userinfo: { ...p.options.userinfo, url: `${own}/user` } });
        if (p.id === "google") p.options.wellKnown = `${own}/.well-known`;
      }
      const cookies = Object.fromEntries((req.headers.cookie ?? "").split("; ").filter(Boolean).map((c) => [c.slice(0, c.indexOf("=")), decodeURIComponent(c.slice(c.indexOf("=") + 1))]));
      Object.assign(req, { cookies, query: { ...Object.fromEntries(url.searchParams), nextauth: url.pathname.replace("/api/auth/", "").split("/") }, body: Object.fromEntries(new URLSearchParams(body.toString())) });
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
  async function byProvider(name: "github" | "google", browser = new Browser(at)) {
    const { to } = await browser.start(name);
    const state = new URL(to).searchParams.get("state")!;
    const done = await browser.go(`${ORIGIN}/api/auth/callback/${name}?code=c&state=${state}`);
    return { browser, to: done.to };
  }
  const accountOf = (email: string) => rt.db.user.findUnique({ where: { email }, include: { collections: true, accounts: true, sessions: true } });

  it("makes an account by a mail link, with one personal collection", async () => {
    const email = someone();
    const { browser, link } = await byMail(` ${email.toUpperCase()} `);
    expect(await accountOf(email)).toBeNull();
    expect((await browser.go(link!)).to).toBe(`${ORIGIN}/library`);
    const me = await call(browser.session, "GET", "/me");
    expect(me.body.account).toMatchObject({ email, role: "user", canPublish: false });
    const user = (await accountOf(email))!;
    expect(user.collections).toMatchObject([{ name: "Personal", isPersonal: true, visibility: "private" }]);
    expect(user.emailVerified).not.toBeNull();
    expect(user.lastLoginAt).not.toBeNull();
    expect(user.termsAcceptedAt).toBeNull();
    // The second time it is the same account
    const again = await byMail(email);
    await again.browser.go(again.link!);
    expect((await call(again.browser.session, "GET", "/me")).body.account.id).toBe(user.id);
  });

  it("a link works once, for its time, and for its address", async () => {
    const email = someone();
    const { link } = await byMail(email);
    const tries = await Promise.all([1, 2, 3, 4].map(() => new Browser(at).go(link!)));
    expect(tries.filter((t) => t.to === `${ORIGIN}/library`)).toHaveLength(1);
    expect(tries.filter((t) => t.to.endsWith("/signin?error=Verification"))).toHaveLength(3);

    const second = await byMail(email);
    const row = await rt.db.verificationToken.findFirstOrThrow({ where: { identifier: email } });
    expect(Math.round((row.expires.getTime() - Date.now()) / 60_000)).toBe(LIMITS.mailLinkMinutes);
    const other = new URL(second.link!);
    other.searchParams.set("email", someone());
    expect((await second.browser.go(other.toString())).to).toContain("error=Verification");
    await rt.db.verificationToken.updateMany({ where: { identifier: email }, data: { expires: new Date(1) } });
    expect((await second.browser.go(second.link!)).to).toContain("error=Verification");
  });

  it("keeps the session and the link only as hashes", async () => {
    const email = someone();
    const { browser, link } = await byMail(email);
    const token = new URL(link!).searchParams.get("token")!;
    const [{ tokenHash }] = await rt.db.verificationToken.findMany({ where: { identifier: email } });
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).not.toBe(token);
    await browser.go(link!);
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
    await browser.go(link!);
    const old = browser.session;
    expect((await browser.go(`${ORIGIN}/api/auth/session`)).body.user).not.toHaveProperty("role");
    const { body } = await browser.go(`${ORIGIN}/api/auth/csrf`);
    await browser.go(`${ORIGIN}/api/auth/signout`, { csrfToken: body.csrfToken, json: "true" });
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
    expect((await browser.go(link!)).to).toBe(`${ORIGIN}/library`);
    expect((await early.browser.go(early.link!)).to).toBe(`${ORIGIN}/signin?error=SignupClosed`);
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
    const { to } = await browser.go(away.toString());
    expect(new URL(to).origin).toBe(ORIGIN);
    const other = new Browser(at);
    await other.start("github");
    expect((await other.go(`${ORIGIN}/api/auth/callback/github?code=c&state=made-up`)).to).toMatch(/^http:\/\/localhost:3000\/signin\?.*error=OAuthCallback$/);
    expect(other.session.cookie).toBeUndefined();
  });

  it("keeps what a sign-in agrees to, on a server that has terms", async () => {
    const who = await person(rt);
    Object.assign(rt.signIn, { termsVersion: "2", privacyVersion: "7" });
    try {
      const first = await byMail(who.email);
      await first.browser.go(first.link!);
      const user = (await accountOf(who.email))!;
      expect(user).toMatchObject({ termsVersion: "2", privacyVersion: "7" });
      rt.signIn.termsVersion = "3";
      const second = await byMail(who.email);
      await second.browser.go(second.link!);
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
    const seen: number[] = [];
    for (let i = 0; i <= LIMITS.signInsPerMinute; i++) seen.push((await browser.go(`${ORIGIN}/api/auth/callback/email?token=x&email=a@example.com`)).status);
    expect(seen.slice(0, -1).every((s) => s === 302)).toBe(true);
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
    const failed = await browser.go(link!);
    expect(failed.to).not.toContain(encodeURIComponent(email));
    const lines = log.mock.calls.flat().join("\n");
    expect(lines).toContain("sign-in SIGNIN_EMAIL_ERROR");
    expect(lines).not.toContain(email.split("@")[0]);
    expect(lines).not.toContain(new URL(link!).searchParams.get("token"));
  });
});
