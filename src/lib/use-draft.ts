import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Refusal } from "./api";
import type { Kept, Session } from "./drafts";

// The one rule for what a person typed and has not saved. A page says what there
// is to keep, and this keeps it, asks before the page goes, and says how it stands.

/** `waiting`: not written yet. `removed`: another tab threw it away. `guest`: there is no account to keep it for. `stays`: there is nothing to lose, but the browser did not let go of the old draft. */
export type DraftState = Kept | "waiting" | "removed" | "guest" | "nothing" | "stays";

type Options = {
  /** False while the page reads what was kept before, and while a save holds everything still. */
  active: boolean;
  /** Something is on its way, so the page should not go now. */
  busy: boolean;
};

/** `now` is a new object with every change, and null when there is nothing to lose. */
export function useDraft<T extends object>(session: Session<T> | null, now: T | null, { active, busy }: Options) {
  const [known, setKnown] = useState<{ what: T; how: Kept | "removed" } | null>(null);
  const [stays, setStays] = useState(false);
  const leaving = useRef(false);
  const latest = useRef(now);
  useLayoutEffect(() => { latest.current = now; }, [now]);
  const state: DraftState = now === null ? (stays ? "stays" : "nothing") : !session ? "guest" : known?.what === now ? known.how : "waiting";

  /** Writes it and reads it back. */
  const keep = useCallback(async (what: T): Promise<boolean> => {
    if (!session) return false;
    const how = await session.keep(what);
    setKnown({ what, how });
    return how === "kept";
  }, [session]);

  useEffect(() => session?.watch((what) => {
    // A doubled tab wrote over it: this one keeps its own again, under another name
    setKnown((old) => (what === "replaced" ? null : old && { ...old, how: "removed" }));
  }), [session]);

  useEffect(() => {
    if (!session || !active || leaving.current) return;
    if (now === null) {
      const drop = () => { if (!leaving.current) void session.drop().then((gone) => setStays(!gone)); };
      drop();
      // The next try, when the person leaves the tab or comes back to it. Without a draft it does nothing
      document.addEventListener("visibilitychange", drop);
      return () => document.removeEventListener("visibilitychange", drop);
    }
    if (state !== "waiting") return;
    const write = () => { if (!leaving.current) void keep(now); };
    const timer = setTimeout(write, 700);
    // A phone may end the page while it is hidden
    const hidden = () => { if (document.visibilityState === "hidden") write(); };
    document.addEventListener("visibilitychange", hidden);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", hidden); };
  }, [session, active, now, state, keep]);

  useEffect(() => {
    if (state !== "elsewhere") return;
    // The person may have signed in again in another tab
    const back = () => { if (document.visibilityState === "visible") setKnown(null); };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [state]);

  const safe = !busy && (state === "nothing" || state === "stays" || state === "kept");
  useEffect(() => {
    if (safe) return;
    const ask = (event: BeforeUnloadEvent) => { if (!leaving.current) event.preventDefault(); };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [safe]);

  useEffect(() => {
    // Back to a page that was left after a save: it would start from what is saved by now
    const back = (event: PageTransitionEvent) => { if (event.persisted && leaving.current) location.reload(); };
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, []);

  /** The person throws it away. It stays, and so does the page, when the browser does not let go of it. */
  const discard = useCallback(async () => {
    if (session && !(await session.drop())) throw new Refusal("draft_stays");
    setStays(false);
    setKnown(null);
  }, [session]);

  return {
    state, keep, discard,
    /** Goes to another page without a question. The draft stays, with all that was typed until then. The page stays too when the browser cannot keep it. */
    goes: useCallback(async (go: () => void) => {
      for (let what: T | null = null; session && latest.current !== null && latest.current !== what; ) {
        what = latest.current;
        if (!(await keep(what))) throw new Refusal("draft_not_kept");
      }
      leaving.current = true;
      go();
    }, [session, keep]),
    /** The page is on its way to another one, so nothing on it should wake up again. */
    isLeaving: useCallback(() => leaving.current, []),
    /** The same without the draft. `saved` is for after a save, when a draft that stays does no harm. */
    leave: useCallback(async (go: () => void, saved: boolean) => {
      leaving.current = true;
      if (session && !(await session.drop()) && !saved) {
        leaving.current = false;
        throw new Refusal("draft_stays");
      }
      go();
    }, [session]),
  };
}

export const DRAFT_TEXT: Record<DraftState, string> = {
  nothing: "", waiting: "",
  kept: "A draft is kept in this browser.",
  failed: "This browser cannot keep a draft, so save before you leave.",
  elsewhere: "Your account is not signed in here any more, so no draft is kept. Sign in again in another tab before you leave.",
  removed: "The draft of this page was thrown away in another tab, so this is not kept. Save before you leave.",
  guest: "",
  stays: "This browser did not let go of your last draft, so it can come back when you load this page again.",
};
