import type { Problem } from "@/lib/files";
import { ago, bytes, minute } from "@/lib/format";
import { pieces } from "@/lib/hidden";
import { KIND, type Kind } from "@/lib/kinds";

/** Text that a person or a file brought: hidden characters are visible, and nothing in it is markup. */
export function Shown({ children }: { children: string }) {
  return pieces(children).map((piece, i) =>
    "text" in piece ? piece.text : <span key={i} className="hidden-character" title="A character that is not visible">{piece.hidden}</span>
  );
}

/** A name keeps its own writing direction and does not turn the text around it. */
export const Name = ({ children }: { children: string }) => <bdi><Shown>{children}</Shown></bdi>;

/** Some proxies rewrite a mail address in a page, which breaks it. In two pieces it stays. */
export function Email({ children }: { children: string }) {
  const at = children.lastIndexOf("@");
  return <bdi>{children.slice(0, at)}<wbr />{children.slice(at)}</bdi>;
}

/** Opens beside the work that a person is in the middle of. */
export const Outside = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer">{children}<span className="sr"> (opens in a new tab)</span></a>
);

export const KindMark = ({ kind }: { kind: Kind }) => <span className="kind">{KIND[kind].name}</span>;
export const When = ({ at, now }: { at: Date | string; now: number }) => <time dateTime={new Date(at).toISOString()} title={minute(at)}>{ago(at, now)}</time>;
export const Size = ({ children }: { children: number }) => <span className="nowrap">{bytes(children)}</span>;

/** What a page says about itself. An `error` is read out at once. */
export function Notice({ tone = "info", title, children }: { tone?: "info" | "error" | "good"; title?: string; children?: React.ReactNode }) {
  return (
    <div className={`notice ${tone}`} role={tone === "error" ? "alert" : "status"}>
      {title && <strong>{title}</strong>}
      {children && <div>{children}</div>}
    </div>
  );
}

/** Why files cannot be saved as they are. */
export const Problems = ({ problems }: { problems: Problem[] }) => problems.length > 0 && (
  <Notice tone="error" title="This cannot be saved yet">
    <ul>{problems.slice(0, 20).map((p, i) => <li key={i}>{p.path !== undefined && <><code><Name>{p.path}</Name></code>: </>}{p.text}</li>)}</ul>
  </Notice>
);

/** After a save, when the library did not take over the name or the description of the files. */
export const OldTexts = () => (
  <Notice title="The library may still show the old name or description">
    <p>The files say something else now. The library takes that over by itself only in a private collection, and only when nothing got in between. To change it, use Edit details on the page of the item.</p>
  </Notice>
);

export const Empty = ({ title, children }: { title: string; children?: React.ReactNode }) => (
  <div className="empty">
    <h2>{title}</h2>
    {children}
  </div>
);

/** Every deletion says it: the server cannot reach into copies of its database. */
export const BACKUPS = "Backups that were made before keep a copy, until the operator of this server deletes them.";
