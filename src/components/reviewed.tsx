"use client";

import { useEffect, useRef, useState } from "react";
import { Refusal, textOf } from "@/lib/api";
import type { Review } from "@/lib/types";
import type { Sending } from "@/lib/secrets";
import { Form, useGoing } from "./controls";
import { BeforePublic, Looked, NoSecret, ReviewItem } from "./review";
import { Notice } from "./text";

type Props = {
  /** Sends the change, with what the person has looked at. It goes on to another page by itself when it has worked. */
  act: (seen: Review[] | null) => Promise<void>;
  action: string;
  close: () => void;
  /** Where the person can read the files of an item. */
  href?: (itemId: string | null) => string | undefined;
  /** Changes when the review does not fit any more, such as with another target. */
  about?: string;
  /** The review that a first try has brought already. */
  given?: Review[];
  /** What the person typed for the change itself. */
  texts?: Sending["texts"];
  children: React.ReactNode;
};

/**
 * A change that can make files public. The server refuses it once with the
 * review of exactly what would become public. The person looks at it and sends it again.
 */
export function Reviewed({ act, action, close, href, about = "", given, texts, children }: Props) {
  const [list, setList] = useState<Review[] | null>(given ?? null);
  const [seen, setSeen] = useState(false);
  const [works, setBusy] = useState(false);
  const going = useGoing(works);
  const busy = works || going;
  const [error, setError] = useState<string | null>(null);
  const top = useRef<HTMLElement>(null);
  // It comes in above the button, where the keyboard has been already
  useEffect(() => { if (list) top.current?.focus(); }, [list]);
  // Consent for one target is none for another, and coming back to the first asks again
  const [last, setLast] = useState(about);
  if (last !== about) {
    setLast(about);
    setList(null);
    setSeen(false);
  }
  async function send() {
    setBusy(true);
    setError(null);
    const is = (problem: unknown, code: string): problem is Refusal => problem instanceof Refusal && problem.code === code;
    let problem: unknown = await act(seen ? list : null).then(() => null, (e: unknown) => e ?? new Error());
    const outdated = is(problem, "review_outdated");
    // Without a review the server answers with one of what is there now
    if (outdated) problem = await act(null).then(() => null, (e: unknown) => e ?? new Error());
    if (is(problem, "review_required")) {
      setSeen(false);
      setList(problem.details!.reviews);
      if (outdated) setError("Something changed while you looked at it, so nothing was done. This is what is there now. Look at it once more.");
    } else if (problem) setError(textOf(problem));
    setBusy(false);
  }
  return (
    <Form busy={busy} texts={texts} onSubmit={() => void send()}>
      {children}
      {list && (
        <section ref={top} tabIndex={-1} aria-label="What becomes public">
          <BeforePublic links={href !== undefined} />
          {list.map((r, i) => <ReviewItem key={r.itemId ?? i} review={r} href={href?.(r.itemId)} />)}
          <NoSecret findings={list.flatMap((r) => r.findings)} />
          <Looked checked={seen} set={setSeen} />
        </section>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="actions">
        <button type="submit" className="primary" disabled={list !== null && !seen}>{works ? "One moment…" : action}</button>
        <button type="button" onClick={close}>Cancel</button>
      </div>
    </Form>
  );
}
