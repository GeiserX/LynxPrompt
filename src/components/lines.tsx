"use client";

import { useState } from "react";
import { Shown } from "./text";

const MOST = 300_000;

/** The lines of a text file, with numbers. As text, never as markup. */
export function Lines({ text, label }: { text: string; label: string }) {
  const cut = text.length > MOST;
  const lines = (cut ? text.slice(0, MOST) : text).replace(/\r?\n$/, "").split(/\r?\n/);
  return (
    <>
      <pre className="lines" tabIndex={0} aria-label={label}>{lines.map((line, i) => <span key={i}><Shown>{line}</Shown>{"\n"}</span>)}</pre>
      {cut && <p className="hint">The file goes on. Download it to see the rest.</p>}
    </>
  );
}

/** Makes what is inside only when it is opened. */
export function Fold({ summary, children }: { summary: React.ReactNode; children: () => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => { if (event.currentTarget.open) setOpen(true); }}>
      <summary>{summary}</summary>
      {open && children()}
    </details>
  );
}
