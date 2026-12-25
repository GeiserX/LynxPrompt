"use client";

import { useState } from "react";
import { Refusal, textOf } from "@/lib/api";
import type { Review } from "@/lib/types";
import { Form } from "./controls";
import { ReviewFiles } from "./review";
import { Notice } from "./text";

type Props = {
  /** Sends the change. It goes on to another page by itself when it has worked. */
  act: (publicReviewed: boolean) => Promise<void>;
  action: string;
  danger?: boolean;
  disabled?: boolean;
  close: () => void;
  /** The heading over the files of one item. */
  heading?: (itemId: string | null) => React.ReactNode;
  /** Changes when the review does not fit any more, such as with another target. */
  about?: string;
  /** The review that a first try has brought already. */
  given?: Review[];
  children: React.ReactNode;
};

/**
 * A change that can make files public. The server refuses it once with the
 * review of exactly those files. The person looks at it and sends it again.
 */
export function Reviewed({ act, action, disabled, close, heading, about = "", given, children }: Props) {
  const [list, setList] = useState<Review[] | null>(given ?? null);
  const [seen, setSeen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
    try {
      await act(list !== null && seen);
    } catch (problem) {
      if (problem instanceof Refusal && problem.code === "review_required") {
        setSeen(false);
        setList(problem.details!.reviews);
      } else setError(textOf(problem));
    }
    setBusy(false);
  }
  return (
    <Form busy={busy} onSubmit={() => void send()}>
      {children}
      {list && (
        <section aria-label="What becomes public">
          <Notice title="Everyone will be able to read these files"><p>Look at them first, above all for passwords and private names.</p></Notice>
          {list.map((r, i) => <div className="panel" key={r.itemId ?? i}>{heading && <h3>{heading(r.itemId)}</h3>}<ReviewFiles review={r} /></div>)}
          <label className="check"><input type="checkbox" checked={seen} onChange={(e) => setSeen(e.target.checked)} /> I looked at the files, and everyone may read them</label>
        </section>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="actions">
        <button type="submit" className="primary" disabled={disabled || (list !== null && !seen)}>{busy ? "One moment…" : action}</button>
        <button type="button" className="quiet" onClick={close}>Cancel</button>
      </div>
    </Form>
  );
}
