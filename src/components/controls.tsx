"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Refusal, textOf } from "@/lib/api";
import { signOut } from "@/lib/auth-client";
import { countDrafts, tidyDrafts } from "@/lib/drafts";
import { count } from "@/lib/format";
import { Notice, Shown } from "./text";

// Small controls that need the browser.

export function Copy({ text, what }: { text: string; what: string }) {
  const [state, setState] = useState<"" | "done" | "failed">("");
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => setState(""), 2_500);
    return () => clearTimeout(timer);
  }, [state]);
  // Without https a browser has no clipboard for a page
  const copy = () => Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => setState("done"), () => setState("failed"));
  return (
    <>
      <button type="button" className="quiet small" onClick={copy} aria-label={`Copy ${what}`}>{state === "done" ? "Copied" : state === "failed" ? "Select it" : "Copy"}</button>
      <span className="sr" role="status">{state === "done" ? `Copied ${what}` : state === "failed" ? "The browser does not allow copying. Select the text by hand." : ""}</span>
    </>
  );
}

/** One command line with its copy button. */
export const Command = ({ children, what = "the command" }: { children: string; what?: string }) => (
  <div className="command">
    <code tabIndex={0}>{children}</code>
    <Copy text={children} what={what} />
  </div>
);

export function ThemeButton({ theme }: { theme: "dark" | "light" }) {
  const [now, setNow] = useState(theme);
  const next = now === "dark" ? "light" : "dark";
  const change = () => {
    document.documentElement.dataset.theme = next;
    document.cookie = `theme=${next}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
    setNow(next);
  };
  return <button type="button" className="link" onClick={change}>{next === "light" ? "Light theme" : "Dark theme"}</button>;
}

/** On every page: nothing of another account stays in this browser. */
export function Tidy({ account }: { account: string | null }) {
  useEffect(() => void tidyDrafts(account), [account]);
  return null;
}

/** Runs one action at a time and keeps what went wrong. */
export function useWork() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A second click can come before the button is off
  const running = useRef(false);
  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (problem) {
      setError(textOf(problem));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

const never = () => () => {};
/** False in the HTML of the server. A form that is sent before the script runs would go out as an address, with all that was typed in it. */
export const useStarted = () => useSyncExternalStore(never, () => true, () => false);

/** A form with one action. While it runs, nothing in it can change, and a dialog around it stays open. */
export function Form({ busy, className, onSubmit, children }: { busy: boolean; className?: string; onSubmit: () => void; children: React.ReactNode }) {
  const box = useRef<HTMLFieldSetElement>(null);
  const last = useRef<Element | null>(null);
  const started = useStarted();
  // What is switched off loses the focus. It comes back when the page stays
  useLayoutEffect(() => {
    if (!busy && last.current instanceof HTMLElement && document.activeElement === document.body) last.current.focus();
    last.current = null;
  }, [busy]);
  return (
    <form data-busy={busy || undefined} data-starting={!started || undefined} onSubmit={(event) => {
      event.preventDefault();
      last.current = box.current?.contains(document.activeElement) ? document.activeElement : null;
      onSubmit();
    }}>
      <fieldset ref={box} role="presentation" className={className} disabled={busy || !started}>{children}</fieldset>
    </form>
  );
}

/** Closes on Escape and on a click outside, like every menu. */
export function Menu({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: Event) => {
      const menu = box.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        menu.querySelector("summary")?.focus();
      } else if (menu.contains(event.target as Node)) return;
      menu.open = false;
    };
    document.addEventListener("keydown", close);
    document.addEventListener("pointerdown", close);
    document.addEventListener("focusin", close);
    return () => {
      document.removeEventListener("keydown", close);
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("focusin", close);
    };
  }, []);
  return (
    <details className="menu" ref={box}>
      <summary>{label}</summary>
      <div className="menu-list">{children}</div>
    </details>
  );
}

export function SignOut({ className = "link" }: { className?: string }) {
  const { busy, error, run } = useWork();
  const [drafts, setDrafts] = useState(0);
  const ask = async () => {
    const kept = await countDrafts();
    setDrafts(kept);
    if (!kept) await run(signOut);
    return kept > 0;
  };
  return (
    <>
      <Confirm title="Sign out and lose your drafts?" open="Sign out" openClass={className} ask={ask} disabled={busy} action="Sign out and lose them" act={signOut}>
        <p>This browser keeps {count(drafts, "draft")} of changes that you have not saved. They go away with the sign-out. Cancel to save them first.</p>
      </Confirm>
      {error && <Notice tone="error">{error}</Notice>}
    </>
  );
}

type DialogProps = {
  title: string;
  /** The button that opens it. */
  open: React.ReactNode;
  openClass?: string;
  wide?: boolean;
  disabled?: boolean;
  /** Runs before it opens. It stays closed when the answer is no. */
  ask?: () => Promise<boolean>;
  children: (close: () => void) => React.ReactNode;
};

/** The dialog of the browser: it keeps the focus, closes on Escape and gives the focus back. While its action runs it stays. */
export function Dialog({ title, open, openClass = "quiet", wide, disabled, ask, children }: DialogProps) {
  const box = useRef<HTMLDialogElement>(null);
  const [shown, setShown] = useState(false);
  const id = useId();
  const works = () => box.current?.querySelector("[data-busy]") != null;
  const close = () => { if (!works()) box.current?.close(); };
  const show = () => { setShown(true); box.current?.showModal(); };
  return (
    <>
      <button type="button" className={openClass} disabled={disabled} onClick={() => (ask ? void ask().then((yes) => { if (yes) show(); }) : show())}>{open}</button>
      <dialog
        ref={box} className={wide ? "wide" : undefined} aria-labelledby={id} onCancel={(event) => { if (works()) event.preventDefault(); }}
        onClose={() => {
          // A browser closes it on the second Escape, whatever the page says
          if (works()) box.current?.showModal();
          else setShown(false);
        }}
      >
        <h2 id={id}><Shown>{title}</Shown></h2>
        {/* `close` reads the ref only when it is called */}
        {/* eslint-disable-next-line react-hooks/refs */}
        {shown && children(close)}
      </dialog>
    </>
  );
}

export type Wait = { seconds: number; stop: () => void };
/** Asks again by itself when the server says that it has too much to do. The person sees how long that takes, and can stop it. */
export function usePatience() {
  const [wait, setWait] = useState<Wait | null>(null);
  async function patiently<T>(work: () => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await work();
      } catch (problem) {
        if (!(problem instanceof Refusal) || problem.code !== "rate_limited") throw problem;
        const end = Date.now() + Math.max(1, problem.details!.retryAfterSeconds) * 1000;
        let timer: ReturnType<typeof setInterval> | undefined;
        try {
          await new Promise<void>((done, failed) => {
            const stop = () => failed(new Refusal("stopped"));
            const tick = () => { const seconds = Math.ceil((end - Date.now()) / 1000); if (seconds > 0) setWait({ seconds, stop }); else done(); };
            timer = setInterval(tick, 500);
            tick();
          });
        } finally {
          clearInterval(timer);
          setWait(null);
        }
      }
    }
  }
  return { wait, patiently };
}
export const Waiting = ({ wait }: { wait: Wait | null }) => wait && (
  <Notice title="The server has too much to do at the moment">
    <p>Your work is safe on this page. It goes on by itself<span aria-hidden="true"> in {count(wait.seconds, "second")}</span>. <button type="button" className="link" onClick={wait.stop}>Stop waiting</button></p>
  </Notice>
);

/** Where the keyboard goes on after the button that it was on has left the page together with its row. */
export function useFocusAfter<T extends HTMLElement>() {
  const target = useRef<T>(null);
  const [asked, setAsked] = useState(0);
  useEffect(() => { if (asked) target.current?.focus(); }, [asked]);
  return [target, () => setAsked((n) => n + 1)] as const;
}

/** Asks once more before `act`, and says what goes. */
export function Confirm({ action, act, danger = true, children, ...dialog }: Omit<DialogProps, "children"> & { action: string; act: () => Promise<unknown>; danger?: boolean; children: React.ReactNode }) {
  return <Dialog {...dialog}>{(close) => <ConfirmBody {...{ close, action, act, danger }}>{children}</ConfirmBody>}</Dialog>;
}

function ConfirmBody({ close, action, act, danger, children }: { close: () => void; action: string; act: () => Promise<unknown>; danger: boolean; children: React.ReactNode }) {
  const { busy, error, run } = useWork();
  return (
    <Form busy={busy} onSubmit={() => run(act)}>
      {children}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="actions">
        <button type="submit" className={danger ? "danger" : "primary"}>{action}</button>
        <button type="button" className="quiet" onClick={close}>Cancel</button>
      </div>
    </Form>
  );
}
