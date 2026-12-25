import type { Metadata } from "next";
import { redirect } from "next/navigation";

export const metadata: Metadata = { title: "Sign in", robots: { index: false, follow: false } };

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
  return (
    <main className="mx-auto max-w-md space-y-4 p-8">
      <h1 className="text-2xl font-semibold">Sign in</h1>
      <p>
        You are about to sign in as <strong className="break-all">{email}</strong>. Go on only if you asked for this mail yourself.
      </p>
      <form method="post" action="/api/auth/callback/email">
        {values.map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
        <button type="submit" className="rounded-md border px-4 py-2 font-medium">Sign in</button>
      </form>
    </main>
  );
}
