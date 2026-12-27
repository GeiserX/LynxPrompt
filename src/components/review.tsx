import { count } from "@/lib/format";
import { secretsIn } from "@/lib/secrets";
import { OPEN_FILE } from "@/lib/tree";
import type { Review } from "@/lib/types";
import { OthersMayUse } from "./terms";
import { Name, Notice, Outside, Shown, Size } from "./text";

// Facts about files, as spec/findings.json names them. The most important ones stand first.
const FACTS: [fact: string, text: string, more?: string][] = [
  ["secret_file_name", "Files with names often used for passwords or keys"],
  ["secret_like_text", "Text that looks like a password or key"],
  ["hidden_character", "Characters that are not visible", "They often come along with copied text, but they can also hide something that an agent reads."],
  ["hook", "Hooks, which run commands by themselves"],
  ["mcp_command", "MCP servers that start a program"],
  ["unclear_frontmatter", "Files with an unclear header. An agent may find hooks or programs in it that are not listed here"],
  ["shell_line", "Lines that an agent may run while it loads the file"],
  ["script", "Scripts", "This site cannot tell what a script does. Read it before you run it."],
  ["executable", "Files marked as executable"],
  ["binary", "Files that are not text"],
];

/** `open` makes the name of a file lead to the file. `editable` is for the owner of a saved item: only they have the editor. `publicly` is for the look before everyone can read them, where the person does not run a script. */
export function Findings({ findings, open, editable = false, publicly = false }: { findings: Review["findings"]; open?: (path: string, name: React.ReactNode) => React.ReactNode; editable?: boolean; publicly?: boolean }) {
  const groups = FACTS.map(([fact, text, more]) => ({ fact, text, more, at: findings.filter((f) => f.fact === fact) })).filter((g) => g.at.length);
  if (!groups.length) return <p className="muted">No script, hook, command, hidden character or secret-like text was found in the files. Read them anyway: this list knows only what it looks for.</p>;
  return (
    <ul className="findings">
      {groups.map(({ fact, text, more, at }) => (
        <li key={fact}>
          <strong>{text}</strong>{" "}
          <span className="mono small">
            {at.slice(0, 12).map((f, i) => <span key={i}>{i > 0 && ", "}{open ? open(f.path, <Name>{f.path}</Name>) : <Name>{f.path}</Name>}{f.line !== null && `:${f.line}`}</span>)}
            {at.length > 12 && <span className="count"> and {at.length - 12} more</span>}
          </span>
          {more && !(publicly && fact === "script") && <p className="hint">{more}{editable && fact === "hidden_character" && " The editor shows them, and you can delete them there."}</p>}
        </li>
      ))}
    </ul>
  );
}

/** For the look before everyone can read the files: once below all of them. Files without any finding say it already. */
export const NoSecret = ({ findings }: { findings: Review["findings"] }) =>
  findings.length > 0 && !findings.some((f) => f.fact.startsWith("secret_")) && <p className="muted">No text that looks like a password or key was found in the files.</p>;

/** What the person has seen, for the server to compare. */
export const stateOf = ({ itemId, version, updatedAt }: Review) => ({ itemId, version, updatedAt });

/** Names and descriptions become public too, and no finding covers them. */
export function SecretTexts({ texts }: { texts: Record<string, string | null | undefined> }) {
  const found = secretsIn([{ kind: "instructions", files: [], texts }])?.texts;
  return found && <p><strong>Text that looks like a password or key:</strong> {found.map((what) => what.toLowerCase()).join(", ")}</p>;
}

/** `links` when the names below lead to the items. */
export const BeforePublic = ({ links }: { links: boolean }) => (
  <Notice title="Everyone will be able to read this">
    <p>Look at it first, above all for passwords and private names. The list has the names of the files and what was found in them, not their text.{links && " Open an item to read it."}</p>
    <OthersMayUse />
  </Notice>
);

/** The consent, without which nothing becomes public. */
export const Looked = ({ checked, disabled, set }: { checked: boolean; disabled?: boolean; set: (on: boolean) => void }) => (
  <label className="check"><input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => set(e.target.checked)} /> I looked at the files, and everyone may read them</label>
);

/** Everything that strangers would see of one item. */
export function ReviewItem({ review, href }: { review: Review; href?: string }) {
  return (
    <div className="panel">
      <h3>{href ? <Outside href={href}><Name>{review.name}</Name></Outside> : <Name>{review.name}</Name>}</h3>
      {review.description ? <p className="plain-text"><Shown>{review.description}</Shown></p> : <p className="muted">No description.</p>}
      <SecretTexts texts={{ "The name": review.name, "The description": review.description }} />
      <Findings publicly findings={review.findings} open={href ? (path, name) => <Outside href={`${href}?${new URLSearchParams({ file: path })}#${OPEN_FILE}`}>{name}</Outside> : undefined} />
      <details>
        <summary>{count(review.files.length, "file")}</summary>
        <ul className="mono small">
          {review.files.map((f) => <li key={f.path}><Name>{f.path}</Name> <span className="muted"><Size>{f.size}</Size>{f.executable && ", executable"}</span></li>)}
        </ul>
      </details>
    </div>
  );
}
