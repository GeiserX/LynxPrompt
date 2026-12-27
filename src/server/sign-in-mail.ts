import { createTransport } from "nodemailer";
import { LIMITS } from "../../packages/core/src";
import { logError } from "./log";
import { siteName, type Settings } from "./settings";

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** What a mail server says to STARTTLS, or to EHLO, when it does not know the command. 503 is the word of Exim and OpenSMTPD for a STARTTLS that they do not offer. */
const UNKNOWN: Record<string, number[]> = { STARTTLS: [500, 502, 503], EHLO: [500, 502] };

/** Why a mail did not go out, in words. They name the setting to look at, and never what is in it. Null when only the code can tell. */
function mailProblem(error: unknown, requireTLS: boolean): string | null {
  const { code, originalCode, command = "", responseCode = 0 } = (error ?? {}) as { code?: string; originalCode?: string; command?: string; responseCode?: number };
  // Without `requireTLS` the server gets a STARTTLS only when it offered one
  if (requireTLS && UNKNOWN[command]?.includes(responseCode)) {
    return "the mail server offers no TLS (STARTTLS) on the port in SMTP_PORT, so nothing was sent. Only for a mail server that has none, such as a relay on your own machine: SMTP_REQUIRE_TLS=false sends without it";
  }
  // Some servers without TLS say this too, and nodemailer does not tell what the server offered
  if (code === "ETLS" && requireTLS && responseCode) {
    return "the mail server did not switch to TLS (STARTTLS), so nothing was sent. Look at the log of the mail server, and at its certificate and key. Only if it has no TLS at all, such as a relay on your own machine: SMTP_REQUIRE_TLS=false sends without it";
  }
  if (code === "ETLS") return "the mail server did not switch to TLS (STARTTLS), so nothing was sent. Look at the log of the mail server, and at its certificate and key";
  if (/CERT|^UNABLE_TO_|^HOSTNAME_MISMATCH$/.test(originalCode ?? "")) {
    return "LynxPrompt does not trust the certificate of the mail server, so nothing was sent. SMTP_HOST has to be a name in that certificate, an authority that the system knows has to have signed it, and it must not have expired";
  }
  if (code === "EDNS") return "the name in SMTP_HOST is not known here. In a container, the names in /etc/hosts of your machine do not count";
  if (originalCode === "ECONNREFUSED") return "nothing answers at the host in SMTP_HOST and the port in SMTP_PORT";
  return null;
}

/**
 * `link` is null for an address without an account while sign-up is closed.
 * The page says the same in both cases, so only the owner of the address learns it.
 */
export async function sendSignInMail(mail: NonNullable<Settings["signIn"]["mail"]>, origin: string, to: string, link: string | null): Promise<void> {
  const app = siteName(process.env);
  const { host } = new URL(origin);
  const lines = link
    ? [`Open this link to sign in to ${host}:`, link, `It works once, for ${LIMITS.mailLinkMinutes} minutes.`]
    : [`Someone tried to sign in to ${host} with this address. There is no account for it, and this server does not accept new ones.`];
  lines.push("If this was not you, ignore this email.");
  const html = lines.map((line) => (line === link ? `<p><a href="${escape(line)}">Sign in to ${escape(app)}</a></p>` : `<p>${escape(line)}</p>`)).join("\n");
  try {
    await createTransport(mail.server).sendMail({ to, from: { name: app, address: mail.from }, subject: `Sign in to ${app}`, text: `${lines.join("\n\n")}\n`, html });
  } catch (error) {
    const why = mailProblem(error, mail.server.requireTLS);
    if (why) logError(`LynxPrompt cannot send the sign-in email: ${why}`);
    throw error;
  }
}
