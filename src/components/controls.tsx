"use client";

import { useEffect, useId, useRef, useState } from "react";
import { textOf } from "@/lib/api";
import { signOut } from "@/lib/auth-client";
import { Notice } from "./text";

// Small controls that need the browser.

export function Copy({ text, what }: { text: string; what: string }) {
  const [state, setState] = useState<"" | "done" | "failed">("");
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => setState(""), 2_500);
    return () => clearTimeout(timer);
  }, [state]);
  const copy = () => navigator.clipboard.writeText(text).then(() => setState("done"), () => setState("failed"));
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

/** Runs one action at a time and keeps what went wrong. */
export function useWork() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (problem) {
      setError(textOf(problem));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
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
  return (
    <>
      <button type="button" className={className} disabled={busy} onClick={() => run(signOut)}>Sign out</button>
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
  onOpen?: () => void;
  children: (close: () => void) => React.ReactNode;
};

/** The dialog of the browser: it keeps the focus, closes on Escape and gives the focus back. */
export function Dialog({ title, open, openClass = "quiet", wide, onOpen, children }: DialogProps) {
  const box = useRef<HTMLDialogElement>(null);
  const [shown, setShown] = useState(false);
  const id = useId();
  const close = () => box.current?.close();
  return (
    <>
      <button type="button" className={openClass} onClick={() => { setShown(true); onOpen?.(); box.current?.showModal(); }}>{open}</button>
      <dialog ref={box} className={wide ? "wide" : undefined} aria-labelledby={id} onClose={() => setShown(false)}>
        <h2 id={id}>{title}</h2>
        {/* `close` reads the ref only when it is called */}
        {/* eslint-disable-next-line react-hooks/refs */}
        {shown && children(close)}
      </dialog>
    </>
  );
}

/** Asks once more before `act`, and says what goes. */
export function Confirm({ title, open, openClass, action, act, danger = true, children }: Omit<DialogProps, "children"> & { action: string; act: () => Promise<unknown>; danger?: boolean; children: React.ReactNode }) {
  return (
    <Dialog title={title} open={open} openClass={openClass}>
      {(close) => <ConfirmBody {...{ close, action, act, danger }}>{children}</ConfirmBody>}
    </Dialog>
  );
}

function ConfirmBody({ close, action, act, danger, children }: { close: () => void; action: string; act: () => Promise<unknown>; danger: boolean; children: React.ReactNode }) {
  const { busy, error, run } = useWork();
  return (
    <form method="dialog" onSubmit={(event) => { event.preventDefault(); void run(act); }}>
      {children}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="actions">
        <button type="submit" className={danger ? "danger" : "primary"} disabled={busy}>{action}</button>
        <button type="button" className="quiet" onClick={close}>Cancel</button>
      </div>
    </form>
  );
}
