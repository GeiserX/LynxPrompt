import { asText } from "../../packages/core/src/kinds";
import type { FileContent } from "../../packages/core/src/paths";
import { isMarkdown } from "@/lib/files";
import { count } from "@/lib/format";
import { OPEN_FILE, treeOf, type Branch } from "@/lib/tree";
import { Lines } from "./lines";
import { Markdown } from "./markdown";
import { Name, Size } from "./text";

type Place = { file: string; source?: string };
/** On a page of the server a file has an address. A page that keeps its state in the browser opens it by itself. */
type Go = { link: (to: Place) => string } | { pick: (to: Place) => void };

function To({ go, to, children, ...more }: { go: Go; to: Place; children: React.ReactNode; className?: string; "aria-current"?: "true" }) {
  return "link" in go ? <a href={`${go.link(to)}#${OPEN_FILE}`} {...more}>{children}</a> : <button type="button" onClick={() => go.pick(to)} {...more} className={more.className ?? "link"}>{children}</button>;
}

export function Tree({ branches, open, go, mark }: { branches: Branch<{ path: string; executable: boolean }>[]; open: string; go: Go; mark?: (path: string) => string | undefined }) {
  return (
    <ul>
      {branches.map((b) => (
        <li key={`${b.file ? "f" : "d"}${b.path}`}>
          {b.file ? (
            <To go={go} to={{ file: b.path }} className="file" aria-current={b.path === open ? "true" : undefined}>
              <Name>{b.name}</Name>
              <span className="mark">{[mark?.(b.path), b.file.executable && "exec"].filter(Boolean).join(" ")}</span>
            </To>
          ) : (
            <details open={open.startsWith(`${b.path}/`) || branches.length < 8}><summary><Name>{b.name}</Name></summary><Tree branches={b.inside} open={open} go={go} mark={mark} /></details>
          )}
        </li>
      ))}
    </ul>
  );
}

type Props = { files: FileContent[]; open: string; source: boolean } & Go;

/** The files of one version: a tree, and the one that is open. A Markdown file is shown formatted, or as its source. */
export function FileView({ files, open, source, ...go }: Props) {
  const file = files.find((f) => f.path === open);
  if (!file) return <p>This version has no such file.</p>;
  const text = asText(file.data);
  const markdown = isMarkdown(open) && text !== null;
  return (
    <div className={files.length > 1 ? "files" : "files single"}>
      {files.length > 1 && <nav className="tree" aria-label="Files"><Tree branches={treeOf(files)} open={open} go={go} /></nav>}
      <div className="sheet">
        {"link" in go && <span id={OPEN_FILE} className="phone" />}
        <header>
          <h2 className="mono"><Name>{open}</Name></h2>
          <span className="muted">
            <Size>{file.data.length}</Size>{text !== null && `, ${count(text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0), "line")}`}{file.executable && ", executable"}
            {markdown && <> · {source ? <To go={go} to={{ file: open }}>Preview</To> : <To go={go} to={{ file: open, source: "1" }}>Source</To>}</>}
          </span>
        </header>
        {text === null ? <p className="body muted">This is not a text file. Download the zip to open it.</p>
          : markdown && !source ? <div className="body"><Markdown>{text}</Markdown></div>
          : text === "" ? <p className="body muted">The file is empty.</p>
          : <Lines text={text} label={open} />}
      </div>
    </div>
  );
}
