import { Fragment } from "react";
import { asText, type Kind } from "../../packages/core/src/kinds";
import type { FileContent } from "../../packages/core/src/paths";
import { changesBetween, newFacts, type Change } from "@/lib/compare";
import { diff, type Hunk } from "@/lib/diff";
import { count } from "@/lib/format";
import { visible } from "@/lib/hidden";
import { Findings } from "./review";
import { Name, Shown, Size } from "./text";

const MOST_FILES = 40;
const MOST_LINES = 3_000;
const WHAT = { added: "New file", deleted: "Deleted", changed: "Changed", switched: "Only the executable mark changed" };

/** The first rows of a comparison, and how many changed lines come after them. */
function firstRows(hunks: Hunk[]): { shown: Hunk[]; left: number } {
  const shown: Hunk[] = [];
  let room = MOST_LINES;
  for (const hunk of hunks) {
    if (room > 0) shown.push(hunk.slice(0, room));
    room -= hunk.length;
  }
  const changed = (some: Hunk[]) => some.reduce((sum, hunk) => sum + hunk.filter((line) => line.type !== "same").length, 0);
  return { shown, left: changed(hunks) - changed(shown) };
}

function Change1({ change }: { change: Change }) {
  const { before, after, what } = change;
  const [a, b] = [before ? asText(before.data) : "", after ? asText(after.data) : ""];
  const compared = what !== "switched" && a !== null && b !== null ? diff(a, b) : null;
  const marks = before && after && before.executable !== after.executable ? (after.executable ? "now executable" : "not executable any more") : after && !before && after.executable ? "executable" : null;
  const { shown, left } = firstRows(compared?.hunks ?? []);
  return (
    <section className="sheet">
      <header>
        <h3 className="mono"><Name>{change.path}</Name></h3>
        <span className="muted">{WHAT[what]}{compared && `, ${count(compared.added, "line")} added, ${compared.removed} removed`}{marks && `, ${marks}`}</span>
      </header>
      {what !== "switched" && !compared && <p className="body muted">Not a text file. {before && <><Size>{before.data.length}</Size> before</>}{before && after && ", "}{after && <><Size>{after.data.length}</Size> after</>}.</p>}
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
      {left > 0 && <p className="body"><strong>{count(left, "more changed line")} not shown here.</strong> Download both versions to see {left === 1 ? "it" : "them"}.</p>}
      {compared && before && after && compared.ends > 0 && <p className="body muted">{count(compared.ends, "line")} with the same text {compared.ends === 1 ? "has" : "have"} another line end: Windows writes it in one way, other systems in another.</p>}
      {compared && before && after && compared.open && <p className="body muted">{compared.open === "new" ? "The last line has no line end any more." : "The last line has a line end now."}</p>}
    </section>
  );
}

/** Facts first, then the files, then the lines. */
export function Changes({ kind, before, after }: { kind: Kind; before: FileContent[]; after: FileContent[] }) {
  const changes = changesBetween(before, after);
  if (!changes.length) return <p>Both have the same files.</p>;
  const facts = newFacts(kind, before, after);
  const counts = (["added", "changed", "switched", "deleted"] as const).map((what) => [what, changes.filter((c) => c.what === what).length] as const).filter(([, n]) => n);
  const words = { added: "new", changed: "changed", switched: "with another executable mark", deleted: "deleted" };
  return (
    <div className="stack">
      <section className="panel" aria-label="What is new">
        <h3>{counts.length === 1 ? `${count(changes.length, "file")} ${words[counts[0][0]]}` : `${count(changes.length, "file")}: ${counts.map(([what, n]) => `${n} ${words[what]}`).join(", ")}`}</h3>
        {facts.length ? <><p>New in the later version:</p><Findings findings={facts} /></> : <p className="muted">No new script, hook, command, hidden character or secret-like text was found. This list knows only what it looks for, so read the changes.</p>}
      </section>
      {changes.slice(0, MOST_FILES).map((change) => <Change1 key={change.path} change={change} />)}
      {changes.length > MOST_FILES && <details><summary>{count(changes.length - MOST_FILES, "more file")}</summary><ul className="mono small">{changes.slice(MOST_FILES).map((c) => <li key={c.path}><Name>{c.path}</Name>, {WHAT[c.what].toLowerCase()}</li>)}</ul></details>}
    </div>
  );
}
