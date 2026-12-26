import { count } from "@/lib/format";
import { secretsIn } from "@/lib/secrets";
import type { Review } from "@/lib/types";
import { Name, Notice, Outside, Shown, Size } from "./text";

// Facts about files, as spec/findings.json names them. The most important ones stand first.
const FACTS: [string, string][] = [
  ["secret_file_name", "Files whose names mostly stand for passwords or keys"],
  ["secret_like_text", "Text that looks like a password or key"],
  ["hidden_character", "Characters that are not visible"],
  ["hook", "Hooks, which run commands by themselves"],
  ["mcp_command", "MCP servers that start a program"],
  ["unclear_frontmatter", "Files whose header cannot be read for sure, so an agent may find hooks or programs in it that are not listed here"],
  ["shell_line", "Lines that an agent may run while it loads the file"],
  ["script", "Scripts"],
  ["executable", "Files marked as executable"],
  ["binary", "Files that are not text"],
];

export function Findings({ findings }: { findings: Review["findings"] }) {
  const groups = FACTS.map(([fact, text]) => ({ fact, text, at: findings.filter((f) => f.fact === fact) })).filter((g) => g.at.length);
  if (!groups.length) return <p className="muted">No script, hook, command, hidden character or secret-like text was found in the files. Read them all the same: this list knows only what it looks for.</p>;
  return (
    <ul className="findings">
      {groups.map(({ fact, text, at }) => (
        <li key={fact}>
          <strong>{text}</strong>{" "}
          <span className="mono small">
            {at.slice(0, 12).map((f, i) => <span key={i}>{i > 0 && ", "}<Name>{f.path}</Name>{f.line !== null && `:${f.line}`}</span>)}
            {at.length > 12 && <span className="count"> and {at.length - 12} more</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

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
      <Findings findings={review.findings} />
      <details>
        <summary>{count(review.files.length, "file")}</summary>
        <ul className="mono small">
          {review.files.map((f) => <li key={f.path}><Name>{f.path}</Name> <span className="muted"><Size>{f.size}</Size>{f.executable && ", executable"}</span></li>)}
        </ul>
      </details>
    </div>
  );
}
