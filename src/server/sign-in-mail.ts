import { createTransport } from "nodemailer";
import { LIMITS } from "../../packages/core/src";
import type { Settings } from "./settings";

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * `link` is null for an address without an account while sign-up is closed.
 * The page says the same in both cases, so only the owner of the address learns it.
 */
export async function sendSignInMail(mail: NonNullable<Settings["signIn"]["mail"]>, origin: string, to: string, link: string | null): Promise<void> {
  const app = process.env.APP_NAME || "LynxPrompt";
  const { host } = new URL(origin);
  const lines = link
    ? [`Open this link to sign in to ${host}:`, link, `It works once, for ${LIMITS.mailLinkMinutes} minutes.`]
    : [`Somebody asked to sign in to ${host} with this address. There is no account for it, and this server takes no new ones.`];
  lines.push("If this was not you, you can ignore this mail.");
  const html = lines.map((line) => (line === link ? `<p><a href="${escape(line)}">Sign in to ${escape(app)}</a></p>` : `<p>${escape(line)}</p>`)).join("\n");
  await createTransport(mail.server).sendMail({ to, from: { name: app, address: mail.from }, subject: `Sign in to ${app}`, text: `${lines.join("\n\n")}\n`, html });
}
