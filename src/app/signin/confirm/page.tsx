import { redirect } from "next/navigation";
import { Bare } from "@/components/shell";
import { MailLink } from "@/components/sign-in";
import { Name } from "@/components/text";
import { siteName } from "@/server/settings";
import { LIMITS } from "../../../../packages/core/src";
import { DraftsHere } from "./drafts";

const FIELDS = ["token", "email", "callbackUrl"] as const;

/**
 * Where a mail link leads. Opening it changes nothing, also when a program opens
 * it first: only the form signs in. src/server/README.md describes the form.
 */
export default async function ConfirmPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const values = FIELDS.map((name) => [name, query[name]] as const).filter((entry): entry is [(typeof FIELDS)[number], string] => typeof entry[1] === "string");
  const { token, email } = Object.fromEntries(values);
  if (!token || !email) redirect("/signin?error=Verification");
  const name = siteName(process.env);
  return (
    <Bare name={name} title="Sign in">
      <h1>Sign in to {name}</h1>
      <p>You are about to sign in as</p>
      <p className="whom"><Name>{email}</Name></p>
      <DraftsHere />
      <MailLink>
        {values.map(([field, value]) => <input key={field} type="hidden" name={field} value={value} />)}
      </MailLink>
      <p className="muted">Continue only if you asked for this email yourself. Otherwise close this page, and nothing happens.</p>
      <p className="muted small">The button works once, for {LIMITS.mailLinkMinutes} minutes after you asked for the email. It signs in this browser.</p>
    </Bare>
  );
}
