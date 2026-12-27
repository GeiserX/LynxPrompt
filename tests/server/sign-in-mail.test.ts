// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readSettings } from "@/server/settings";
import { sendSignInMail } from "@/server/sign-in-mail";
import { mailbox } from "./mailbox";

const ORIGIN = "http://localhost:3000";
const LINK = `${ORIGIN}/signin/confirm?token=the-token`;
const [TO, PASSWORD] = ["someone@example.com", "the-password"];

describe("the sign-in email", () => {
  const log: string[] = [];
  let box: Awaited<ReturnType<typeof mailbox>>;
  let tls: { key: string; cert: string };

  beforeAll(() => {
    const folder = mkdtempSync(join(tmpdir(), "certificate-"));
    try {
      const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
      const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", key, "-out", cert], { encoding: "utf8" });
      expect(made.status, made.stderr).toBe(0);
      tls = { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    log.length = 0;
    await box.close();
  });

  /** Sends one mail with these settings, and gives the error when it did not go out. */
  async function send(more: Record<string, string> = {}, ca?: string): Promise<unknown> {
    vi.spyOn(console, "error").mockImplementation((line) => void log.push(line));
    const env = { NEXTAUTH_URL: ORIGIN, NEXTAUTH_SECRET: "a-secret", SMTP_HOST: "localhost", SMTP_PORT: `${box.port}`, SMTP_USER: "me", SMTP_PASSWORD: PASSWORD, ...more };
    const mail = readSettings(env).signIn.mail!;
    return sendSignInMail(ca ? { ...mail, server: { ...mail.server, tls: { ca } } as typeof mail.server } : mail, ORIGIN, TO, LINK).then(() => null, (error) => error);
  }

  it.each([{}, { SMTP_REQUIRE_TLS: "" }, { SMTP_REQUIRE_TLS: "true" }] as Record<string, string>[])("tells a mail server without TLS neither the login nor the mail, and the log says why: %j", async (more) => {
    box = await mailbox();
    const error = await send(more);
    expect(box.said.filter((line) => !/^(EHLO |STARTTLS$)/.test(line))).toEqual([]);
    expect(box.mails).toEqual([]);
    expect(error).toBeInstanceOf(Error);
    expect(log.join("\n")).toMatch(/^\[lynxprompt\] LynxPrompt cannot send the sign-in email: the mail server offers no TLS.*SMTP_REQUIRE_TLS=false/);
  });

  it("sends without TLS when the operator says so", async () => {
    box = await mailbox();
    expect(await send({ SMTP_REQUIRE_TLS: "false" })).toBeNull();
    expect(box.said.some((line) => line.startsWith("AUTH PLAIN "))).toBe(true);
    expect(box.link(TO)).toBe(LINK);
    expect(log).toEqual([]);
  });

  it.each(["", "false"])("sends the login and the mail over TLS when the mail server offers it, with SMTP_REQUIRE_TLS=%j", async (value) => {
    box = await mailbox(0, tls);
    expect(await send({ SMTP_REQUIRE_TLS: value }, tls.cert)).toBeNull();
    expect(box.said.slice(0, 2)).toEqual([expect.stringMatching(/^EHLO /), "STARTTLS"]);
    expect(box.said.slice(2).filter((line) => !line.startsWith("TLS "))).toEqual([]);
    expect(box.link(TO)).toBe(LINK);
  });

  it("sends nothing to a mail server whose certificate it does not trust, and the log says why", async () => {
    box = await mailbox(0, tls);
    expect(await send()).toBeInstanceOf(Error);
    expect(box.said).toEqual([expect.stringMatching(/^EHLO /), "STARTTLS"]);
    expect(log.join("\n")).toMatch(/^\[lynxprompt\] LynxPrompt cannot send the sign-in email: LynxPrompt does not trust the certificate.*SMTP_HOST.*expired/);
  });

  // What mail servers without TLS say to STARTTLS, and one that knows only HELO says to EHLO
  it.each([{ STARTTLS: "500 5.5.1 Command unrecognized", unlisted: true }, { STARTTLS: "503 STARTTLS command used when not advertised", unlisted: true }, { STARTTLS: "500 5.5.1 Command unrecognized" }, { EHLO: "500 unknown command" }, { EHLO: "502 not implemented" }])("says that the mail server has no TLS when it does not know the command: %j", async (refuses) => {
    box = await mailbox(0, undefined, refuses);
    expect(await send()).toBeInstanceOf(Error);
    expect(log.join("\n")).toMatch(/: the mail server offers no TLS.*SMTP_REQUIRE_TLS=false/);
  });

  // A server without TLS can say the same as one whose TLS is broken, so the text has to be true for both
  it.each([true, false])("names the certificate, and the switch only for a server without TLS, when the answer fits both: unlisted %j", async (unlisted) => {
    box = await mailbox(0, undefined, { STARTTLS: "454 4.7.0 TLS not available due to local problem", unlisted });
    expect(await send()).toBeInstanceOf(Error);
    expect(box.said.filter((line) => !/^(EHLO |STARTTLS$)/.test(line))).toEqual([]);
    expect(log.join("\n")).toMatch(/: the mail server did not switch to TLS.*certificate and key\. Only if it has no TLS at all.*SMTP_REQUIRE_TLS=false/);
  });

  it("sends without TLS to a server that does not list it, when the operator says so", async () => {
    box = await mailbox(0, undefined, { STARTTLS: "454 4.7.0 TLS not available due to local problem", unlisted: true });
    expect(await send({ SMTP_REQUIRE_TLS: "false" })).toBeNull();
    expect(box.said).not.toContain("STARTTLS");
    expect(box.link(TO)).toBe(LINK);
  });

  it("does not name the switch when it is off already and TLS fails", async () => {
    box = await mailbox(0, undefined, { STARTTLS: "454 4.7.0 TLS not available due to local problem" });
    expect(await send({ SMTP_REQUIRE_TLS: "false" })).toBeInstanceOf(Error);
    expect(box.said.filter((line) => !/^(EHLO |STARTTLS$)/.test(line))).toEqual([]);
    expect(log.join("\n")).toMatch(/: the mail server did not switch to TLS/);
    expect(log.join("\n")).not.toMatch(/offers no TLS|SMTP_REQUIRE_TLS/);
  });

  it("does not talk about TLS when the mail server refuses the client", async () => {
    box = await mailbox(0, undefined, { EHLO: "550 5.7.1 not from your address" });
    expect(await send()).toBeInstanceOf(Error);
    expect(log.join("\n")).not.toMatch(/TLS/);
  });

  it.each([
    ["a host that nobody knows", { SMTP_HOST: "no-such-host.invalid" }, /: the name in SMTP_HOST is not known here/],
    ["a port where nothing answers", { SMTP_PORT: "1" }, /: nothing answers at the host in SMTP_HOST and the port in SMTP_PORT$/],
  ])("says why it cannot send with %s, and names the setting only", async (_, more, why) => {
    box = await mailbox();
    expect(await send(more)).toBeInstanceOf(Error);
    expect(log.join("\n")).toMatch(why);
    for (const value of ["no-such-host", "localhost", PASSWORD, TO]) expect(log.join("\n")).not.toContain(value);
  });

  it("uses TLS from the first byte on port 465 only", async () => {
    box = await mailbox();
    const server = (port: string) => readSettings({ NEXTAUTH_URL: ORIGIN, NEXTAUTH_SECRET: "a-secret", SMTP_HOST: "localhost", SMTP_PORT: port }).signIn.mail!.server;
    expect(["465", "587", "", "25"].map((port) => [server(port).secure, server(port).requireTLS])).toEqual([[true, false], [false, true], [false, true], [false, true]]);
  });
});
