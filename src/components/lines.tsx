"use client";

import { useState } from "react";
import spec from "../../spec/findings.json";
import { count } from "@/lib/format";
import { Shown } from "./text";

const MOST = 300_000;
const MOST_LINES = 20_000;
const MOST_HIDDEN = 5_000;
const HIDDEN = new RegExp(spec.hiddenInText, "gu");

/** Where a page stops to show a text. Each line and each hidden character costs an element. */
function endOf(text: string): number {
  let end = Math.min(text.length, MOST);
  let at = -1;
  for (let lines = 0; lines < MOST_LINES; lines++) {
    at = text.indexOf("\n", at + 1);
    if (at < 0 || at >= end) break;
    if (lines === MOST_LINES - 1) end = at + 1;
  }
  let hidden = 0;
  for (const { index } of text.slice(0, end).matchAll(HIDDEN)) if (++hidden > MOST_HIDDEN) return index;
  return end;
}

/** The lines of a text file, with numbers. As text, never as markup. */
export function Lines({ text, label }: { text: string; label: string }) {
  const end = endOf(text);
  // Numbered as a finding counts them: a lone carriage return ends a line too, and stays visible
  const lines = text.slice(0, end).replace(/\r?\n$/, "").split(/\r?\n|(?<=\r)/);
  return (
    <>
      <pre className="lines" tabIndex={0} aria-label={label}>{lines.map((line, i) => <span key={i}><Shown>{line}</Shown>{"\n"}</span>)}</pre>
      {end < text.length && <p className="hint">The file goes on for {count(text.length - end, "more character")}. Download it to see the rest.</p>}
    </>
  );
}

/** Makes what is inside only when it is opened. */
export function Fold({ summary, open = false, children }: { summary: React.ReactNode; /** Open from the start. */ open?: boolean; children: () => React.ReactNode }) {
  const [opened, setOpened] = useState(open);
  return (
    <details open={open || undefined} onToggle={(event) => { if (event.currentTarget.open) setOpened(true); }}>
      <summary>{summary}</summary>
      {opened && children()}
    </details>
  );
}
