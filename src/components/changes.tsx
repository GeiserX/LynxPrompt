import { Fragment } from "react";
import { asText, type Kind } from "../../packages/core/src/kinds";
import type { FileContent } from "../../packages/core/src/paths";
import { changesBetween, newFacts, type Change } from "@/lib/compare";
import { diff, type Diff, type Hunk } from "@/lib/diff";
import { count } from "@/lib/format";
import { visible } from "@/lib/hidden";
import { roomFor } from "@/lib/room";
import { Findings } from "./review";
import { Name, Notice, Shown, Size } from "./text";

const MOST_FILES = 40;
const MOST_LINES = 3_000;
const WHAT = { added: "New file", deleted: "Deleted", changed: "Changed", switched: "Only the executable mark changed" };

type Compared = { change: Change; diff: Diff | null; shown: Hunk[]; /** Changed lines that are not shown, or not whole. */ left: number };

/** The lines of one file that fit, with the room that all files of the view share. */
function compared(change: Change, room: (text: string) => number): Compared {
  const [a, b] = [change.before ? asText(change.before.data) : "", change.after ? asText(change.after.data) : ""];
  if (change.what === "switched" || a === null || b === null) return { change, diff: null, shown: [], left: 0 };
  const all = diff(a, b);
  const shown: Hunk[] = [];
  let [lines, left] = [MOST_LINES, 0];
  for (const hunk of all.hunks) {
    const fit: Hunk = [];
    for (const line of hunk) {
      const text = `${line.text}\n`;
      const end = lines > 0 ? room(text) : 0;
      if (end > 0) fit.push(end < text.length ? { ...line, text: line.text.slice(0, end) } : line);
      if (end < text.length) { lines = 0; if (line.type !== "same") left++; }
      else lines--;
    }
    if (fit.length) shown.push(fit);
  }
  return { change, diff: all, shown, left };
}

function OneChange({ of: { change, diff: compared, shown, left } }: { of: Compared }) {
  const { before, after, what } = change;
  const marks = before && after && before.executable !== after.executable ? (after.executable ? "now executable" : "not executable any more") : after && !before && after.executable ? "executable" : null;
  return (
    <section className="sheet">
      <header>
        <h3 className="mono"><Name>{change.path}</Name></h3>
        <span className="muted">{WHAT[what]}{compared && `, ${count(compared.added, "line")} added, ${compared.removed} removed`}{marks && `, ${marks}`}</span>
      </header>
      {what !== "switched" && !compared && <p className="body muted">This is not a text file. {before && <><Size>{before.data.length}</Size> before</>}{before && after && ", "}{after && <><Size>{after.data.length}</Size> after</>}.</p>}
      {shown.length > 0 && (
        <pre className="lines diff" tabIndex={0} aria-label={`Changes in ${visible(change.path)}`}>
          {shown.map((hunk, h) => (
            <Fragment key={h}>
              {h > 0 && <span className="gap">…{"\n"}</span>}
              {hunk.map((line, i) => (
                <span key={i} className={line.type} data-old={line.type === "add" ? "" : line.old} data-new={line.type === "del" ? "" : line.new}>
                  <span className="sign">{{ same: " ", add: "+", del: "-" }[line.type]}</span><Shown>{line.text}</Shown>{"\n"}
                </span>
              ))}
            </Fragment>
          ))}
        </pre>
      )}
      {left > 0 && <p className="body"><strong>{count(left, "changed line")} not shown here, or not whole.</strong> Download both versions to see {left === 1 ? "it" : "them"}.</p>}
      {compared && before && after && compared.ends > 0 && <p className="body muted">{count(compared.ends, "line")} with the same text {compared.ends === 1 ? "has" : "have"} another line end: Windows writes it in one way, other systems in another.</p>}
      {compared && before && after && compared.open && <p className="body muted">{compared.open === "new" ? "The last line has no line end any more." : "The last line has a line end now."}</p>}
    </section>
  );
}

/** Facts first, then the files, then the lines. `publicly` is for the look before everyone can read them: then it says at the top what is missing here. */
export function Changes({ kind, before, after, publicly = false }: { kind: Kind; before: FileContent[]; after: FileContent[]; publicly?: boolean }) {
  const changes = changesBetween(before, after);
  if (!changes.length) return <p>Both have the same files.</p>;
  const facts = newFacts(kind, before, after);
  const room = roomFor();
  const views = changes.slice(0, MOST_FILES).map((change) => compared(change, room));
  const missing = [...views.filter(({ left, diff: all, change }) => left > 0 || (!all && change.what !== "switched")).map((v) => v.change), ...changes.slice(MOST_FILES)].filter((c) => c.after);
  const counts = (["added", "changed", "switched", "deleted"] as const).map((what) => [what, changes.filter((c) => c.what === what).length] as const).filter(([, n]) => n);
  const words = { added: "new", changed: "changed", switched: "with another executable mark", deleted: "deleted" };
  return (
    <div className="stack">
      {publicly && missing.length > 0 && <NotAllShown paths={missing.map((c) => c.path)} />}
      <section className="panel" aria-label="What is new">
        <h3>{counts.length === 1 ? `${count(changes.length, "file")} ${words[counts[0][0]]}` : `${count(changes.length, "file")}: ${counts.map(([what, n]) => `${n} ${words[what]}`).join(", ")}`}</h3>
        {facts.length ? <><p>New in the later version:</p><Findings findings={facts} /></> : <p className="muted">No new script, hook, command, hidden character or secret-like text was found. This list knows only what it looks for, so read the changes.</p>}
      </section>
      {views.map((view) => <OneChange key={view.change.path} of={view} />)}
      {changes.length > MOST_FILES && <details><summary>{count(changes.length - MOST_FILES, "more file")}</summary><ul className="mono small">{changes.slice(MOST_FILES).map((c) => <li key={c.path}><Name>{c.path}</Name>, {WHAT[c.what].toLowerCase()}</li>)}</ul></details>}
    </div>
  );
}

/** In a look before files become public. */
export const NotAllShown = ({ paths }: { paths: string[] }) => (
  <Notice tone="error" title="This page does not show everything that becomes public">
    <p>Of {paths.length === 1 ? "this file" : "these files"} it shows only a part, or nothing: <span className="mono small">{paths.slice(0, 20).map((path, i) => <span key={i}>{i > 0 && ", "}<Name>{path}</Name></span>)}{paths.length > 20 && ` and ${paths.length - 20} more`}</span>. Open {paths.length === 1 ? "it" : "them"} in a program of your own before you go on.</p>
  </Notice>
);
