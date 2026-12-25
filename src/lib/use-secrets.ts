import { useRef, useState } from "react";
import { sameFile } from "./files";
import { secretsIn, type Secrets, type Sending } from "./secrets";

const same = (a: Sending, b: Sending) =>
  a.kind === b.kind &&
  (a.files === b.files || (a.files.length === b.files.length && a.files.every((f, i) => f.path === b.files[i].path && sameFile(f, b.files[i])))) &&
  [...new Set([...Object.keys(a.texts), ...Object.keys(b.texts)])].every((what) => (a.texts[what] ?? "") === (b.texts[what] ?? ""));
const known = (list: Sending[], one: Sending) => list.some((other) => same(other, one));

/**
 * The question before a save. The answer "it is no secret" counts for exactly
 * the content that was asked about: a change asks again, and a second try does not.
 */
export function useSecrets() {
  const cleared = useRef<Sending[]>([]);
  const [asked, setAsked] = useState<Sending[] | null>(null);
  return {
    /** True when the save may go on. Otherwise the page shows the question. */
    pass(sent: Sending[]): boolean {
      const open = sent.filter((one) => secretsIn([one]) && !known(cleared.current, one));
      setAsked(open.length ? open : null);
      return !open.length;
    },
    /** The person looked at them and says that they are none. */
    clear(): void {
      cleared.current = [...cleared.current, ...(asked ?? [])];
      setAsked(null);
    },
    /** What to ask about, as long as all of it is still what would go out. */
    question: (sent: Sending[]): Secrets | null => (asked?.every((one) => known(sent, one)) ? secretsIn(asked) : null),
  };
}
