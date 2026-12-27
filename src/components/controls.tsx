"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ask, NOBODY, pageAccount, Refusal, textOf } from "@/lib/api";
import { signOut, take, type Ending } from "@/lib/auth-client";
import { countDrafts, tidyDrafts } from "@/lib/drafts";
import { count } from "@/lib/format";
import type { Sending } from "@/lib/secrets";
import { useSecrets } from "@/lib/use-secrets";
import { SecretsAsk } from "./secrets";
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
      <button type="button" className="small" onClick={copy} aria-label={`Copy ${what}`}>{state === "done" ? "Copied" : state === "failed" ? "Select it" : "Copy"}</button>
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

/** What the page before this one left for it. It comes a moment after the start: a screen reader reads out only what changes. */
export function useLeft(what: Parameters<typeof take>[0]): string | null {
  const [left, setLeft] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setLeft(take(what)), 100);
    return () => clearTimeout(timer);
  }, [what]);
  return left;
}

const ENDED: Record<Ending, string> = {
  out: "You are signed out.",
  everywhere: "You are signed out in every browser.",
  delete: "Your account and everything in it are deleted from this server.",
};
/** On the pages that a sign-out and the end of an account lead to. */
export function Ended() {
  const left = useLeft("ended");
  const text = left && pageAccount() === NOBODY ? ENDED[left as Ending] : undefined;
  return <div role="status" className={text && "notice good"}>{text}</div>;
}

/** To the sign-in, and back to this page after it. */
export function SignInHere({ children }: { children: React.ReactNode }) {
  const here = useSyncExternalStore(never, () => location.pathname + location.search, () => null);
  return <a href={here === null ? "/signin" : `/signin?to=${encodeURIComponent(here)}`}>{children}</a>;
}

/**
 * Counts a visit with the Umami of the operator: the request that its tracker sends for a page.
 * The tracker itself does not run here, because a script of another server could read files and drafts.
 */
export function Visit({ endpoint, website }: { endpoint: string; website: string }) {
  const counted = useRef(false);
  useEffect(() => {
    if (counted.current) return;
    counted.current = true;
    try {
      // Who does not want to be counted, as the tracker finds out
      const [page, browser] = [window as { doNotTrack?: unknown }, navigator as { doNotTrack?: unknown; msDoNotTrack?: unknown }];
      const wish = page.doNotTrack || browser.doNotTrack || browser.msDoNotTrack;
      if (wish === 1 || wish === "1" || wish === "yes" || localStorage.getItem("umami.disabled")) return;
      const from = document.referrer ? new URL(document.referrer) : null;
      // The address of an own page can name what a person has
      const referrer = from && from.origin !== location.origin ? Object.assign(from, { search: "", hash: "" }).href : "";
      const payload = {
        website, hostname: location.hostname, url: location.origin + location.pathname, title: document.title, referrer,
        language: navigator.language, screen: `${screen.width}x${screen.height}`,
      };
      fetch(endpoint, { method: "POST", keepalive: true, credentials: "omit", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "event", payload }) }).catch(() => undefined);
    } catch {
      // A visit that is not counted is no problem of the person
    }
  }, [endpoint, website]);
  return null;
}

const DAYS = [1, 7, 30, 90, 365];
/** For how many days a token lives. With `most`, no longer than that. */
export function Days({ id, value, set, most }: { id: string; value: number; set: (days: number) => void; most?: number }) {
  const choices = most === undefined ? DAYS : [...DAYS.filter((n) => n < most), most];
  return <select id={id} value={value} onChange={(e) => set(Number(e.target.value))}>{choices.map((n) => <option key={n} value={n}>{count(n, "day")}</option>)}</select>;
}

/** Older browsers do not say when they go to another page. */
const ways = () => (window as { navigation?: EventTarget }).navigation;
/** Calls `stay` when this page stays after all: the person stopped the loading, or came back to the page. */
export function onStay(stay: () => void): () => void {
  const way = ways();
  window.addEventListener("pageshow", stay);
  way?.addEventListener("navigateerror", stay);
  return () => { window.removeEventListener("pageshow", stay); way?.removeEventListener("navigateerror", stay); };
}

type Way = Event & { hashChange: boolean; downloadRequest: string | null; destination: { sameDocument: boolean } };
/** True from the moment when an action has called up another page until that page is there. The action is done by then, so nobody should start it again. */
export function useGoing(busy: boolean): boolean {
  const [going, setGoing] = useState(false);
  useEffect(() => {
    const way = ways();
    if (!busy || !way) return;
    const go = (event: Event) => {
      const { hashChange, downloadRequest, destination } = event as Way;
      if (!hashChange && downloadRequest === null && !destination.sameDocument) setGoing(true);
    };
    way.addEventListener("navigate", go);
    // Some browsers start a moment after the action has ended
    return () => { setTimeout(() => way.removeEventListener("navigate", go), 100); };
  }, [busy]);
  useEffect(() => onStay(() => setGoing(false)), []);
  return going;
}

/** Runs one action at a time and keeps what went wrong. */
export function useWork() {
  const [busy, setBusy] = useState(false);
  const going = useGoing(busy);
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
  return { busy: busy || going, error, setError, run };
}

const never = () => () => {};
/** False in the HTML of the server. A form that is sent before the script runs would go out as an address, with all that was typed in it. */
export const useStarted = () => useSyncExternalStore(never, () => true, () => false);

/**
 * What is switched off during an action loses the focus. Afterwards it goes back
 * to where it was, or to `other` when that is gone. Call the answer when the action starts.
 */
export function useFocusBack(busy: boolean, other: () => HTMLElement | null | undefined): () => void {
  const last = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (busy) return;
    const at = last.current;
    last.current = null;
    if (!at || (document.activeElement && document.activeElement !== document.body)) return;
    (at instanceof HTMLElement && at.isConnected && !at.matches(":disabled") ? at : other())?.focus();
  });
  return () => { last.current = document.activeElement === document.body ? null : document.activeElement; };
}

const NO_FILES: Sending["files"] = [];
type FormProps = {
  busy: boolean; className?: string; onSubmit: () => void; children: React.ReactNode;
  /** What a person typed into it and it sends. It is asked about first when it looks like a password or a key. */
  texts?: Sending["texts"];
};

/** A form with one action. `busy` comes from `useWork`, or from `useGoing` with a state of one's own. While it runs, and while the page after it loads, nothing in it can change, and a dialog around it stays open. */
export function Form({ busy, className, onSubmit, texts, children }: FormProps) {
  const box = useRef<HTMLFieldSetElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const started = useStarted();
  const secrets = useSecrets();
  const sent: Sending[] = texts ? [{ kind: "instructions", files: NO_FILES, texts }] : [];
  const question = secrets.question(sent);
  const remember = useFocusBack(busy, () => box.current?.querySelector<HTMLElement>("[type=submit]:enabled"));
  const go = () => { remember(); onSubmit(); };
  return (
    <form ref={form} data-busy={busy || undefined} data-starting={!started || undefined} onSubmit={(event) => {
      event.preventDefault();
      if (secrets.pass(sent)) go();
    }}>
      <fieldset ref={box} role="presentation" className={className} disabled={busy || !started}>{children}</fieldset>
      {question && !busy && <SecretsAsk found={question} save={() => { secrets.clear(); form.current!.requestSubmit(); }} />}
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
    const account = pageAccount();
    const kept = account ? await countDrafts(account) : 0;
    setDrafts(kept);
    if (!kept) await run(signOut);
    return kept > 0;
  };
  return (
    <>
      <Confirm title="Sign out and lose your drafts?" open="Sign out" openClass={className} ask={ask} disabled={busy} action="Sign out and lose them" act={signOut}>
        <p>This browser keeps {count(drafts, "draft")} of changes that you have not saved. Signing out deletes {drafts === 1 ? "it" : "them"}. Cancel to save your changes first.</p>
      </Confirm>
      {error && <Notice tone="error">{error}</Notice>}
    </>
  );
}

type Link = { path: string; query?: Record<string, string>; label: string; /** Its address takes no account. The question before it still says which one. */ nameless?: boolean };
/**
 * Links to downloads of the API, for the account that the page was made for. The
 * address says which one, and the server refuses another. A refused download
 * tells a person nothing, so a small question goes first and its answer stands here.
 */
export function Download({ account = NOBODY, first, links, className = "" }: { account?: string; first: string; links: Link[]; className?: string }) {
  const { busy, error, run } = useWork();
  const [started, setStarted] = useState(false);
  const get = (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    const { href } = event.currentTarget;
    setStarted(false);
    void run(async () => {
      await ask("GET", first);
      Object.assign(document.createElement("a"), { href, download: "" }).click();
      setStarted(true);
    });
  };
  return (
    <>
      {links.map(({ path, query, label, nameless }) => <a key={label} className={`button ${className}`} href={`/api/v2${path}${nameless ? "" : `?${new URLSearchParams({ ...query, forAccount: account })}`}`} download aria-disabled={busy || undefined} onClick={get}>{label}</a>)}
      <span className="hint later" role="status">{busy ? "Asking the server for the download…" : started && "The download starts."}</span>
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
export function Dialog({ title, open, openClass, wide, disabled, ask, children }: DialogProps) {
  const box = useRef<HTMLDialogElement>(null);
  const [shown, setShown] = useState(false);
  const id = useId();
  const works = () => box.current?.querySelector("[data-busy]") != null;
  // The page closes it when its action is done, which can be a moment before the form knows
  const done = useRef(false);
  const close = () => { done.current = true; box.current?.close(); };
  const show = () => { done.current = false; setShown(true); box.current?.showModal(); };
  return (
    <>
      <button type="button" className={openClass} disabled={disabled} onClick={() => (ask ? void ask().then((yes) => { if (yes) show(); }) : show())}>{open}</button>
      <dialog
        ref={box} className={wide ? "wide" : undefined} aria-labelledby={id} onCancel={(event) => { if (works()) event.preventDefault(); }}
        onClose={() => {
          // A browser closes it on the second Escape, whatever the page says
          if (works() && !done.current) box.current?.showModal();
          else setShown(false);
        }}
      >
        <h2 id={id}><Shown>{title}</Shown></h2>
        {/* `close` uses the refs only when it is called */}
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
  <Notice title="The server is busy">
    <p>Your work is safe on this page. Saving continues by itself<span aria-hidden="true"> in {count(wait.seconds, "second")}</span>. <button type="button" className="link" onClick={wait.stop}>Stop waiting</button></p>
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

export function ConfirmBody({ close, action, act, danger, ready = true, children }: { close: () => void; action: string; act: () => Promise<unknown>; danger: boolean; ready?: boolean; children: React.ReactNode }) {
  const { busy, error, run } = useWork();
  return (
    <Form busy={busy} onSubmit={() => run(act)}>
      {children}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="actions">
        <button type="submit" className={danger ? "danger" : "primary"} disabled={!ready}>{action}</button>
        <button type="button" onClick={close}>Cancel</button>
      </div>
    </Form>
  );
}
