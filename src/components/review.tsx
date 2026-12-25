import { count } from "@/lib/format";
import type { Review } from "@/lib/types";
import { Name, Size } from "./text";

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
/** What a client asks about before it sends it. */
export const looksSecret = ({ fact }: { fact: string }) => fact === "secret_like_text" || fact === "secret_file_name";
export const factText = (fact: string) => FACTS.find(([key]) => key === fact)?.[1] ?? fact;

export function Findings({ findings }: { findings: Review["findings"] }) {
  const groups = FACTS.map(([fact, text]) => ({ fact, text, at: findings.filter((f) => f.fact === fact) })).filter((g) => g.at.length);
  if (!groups.length) return <p className="muted">No script, hook, command, hidden character or secret-like text was found. Read the files all the same: this list knows only what it looks for.</p>;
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

/** Everything that would become public in one item. */
export function ReviewFiles({ review }: { review: Review }) {
  return (
    <>
      <Findings findings={review.findings} />
      <details>
        <summary>{count(review.files.length, "file")}</summary>
        <ul className="mono small">
          {review.files.map((f) => <li key={f.path}><Name>{f.path}</Name> <span className="muted"><Size>{f.size}</Size>{f.executable && ", executable"}</span></li>)}
        </ul>
      </details>
    </>
  );
}
