import { Fragment } from "react";
import type { Token, Tokens } from "marked";
import { readFrontmatter } from "../../packages/core/src/kinds";
import { fits } from "@/lib/room";
import { MOST_CHARACTERS, tokensOf } from "@/lib/markdown-tokens";
import { Lines } from "./lines";
import { Shown } from "./text";

// A preview of Markdown. `marked` only takes the text apart. Every piece becomes
// a React element here, so there is no HTML that a file could bring: tags are
// shown as text, a picture as its words, and a link leads only to the web.

const NAMED = new Map(Object.entries({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "©", hellip: "…", mdash: "—", ndash: "–" }));
const decode = (text: string) =>
  text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (all, dec, hex, name) => {
    if (name) return NAMED.get(name.toLowerCase()) ?? all;
    const code = parseInt(dec ?? hex, dec ? 10 : 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : all;
  });

/** The address when it leads to the web or to a mail program, else null. */
export function webAddress(href: string): string | null {
  const text = decode(href).trim();
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  return ["https:", "http:", "mailto:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
}

const ADDRESS = /[\p{L}\p{N}_-]+(?:[.\u3002\uff0e\uff61][\p{L}\p{N}_-]+)+/gu;
const wordsOf = (tokens: Token[] | undefined): string => (tokens ?? []).map((t) => ("tokens" in t && t.tokens ? wordsOf(t.tokens) : decode("text" in t ? String(t.text) : t.raw))).join("");

/** As a person reads it. A percent sign can stand there for itself. */
function readable(path: string): string {
  try { return decodeURIComponent(path); } catch { return path; }
}

/** Where a link really leads, when its words name another place, else null. */
export function realPlace(words: string, to: string): string | null {
  const url = new URL(to);
  const place = url.protocol === "mailto:" ? readable(url.pathname) : url.host;
  const said = [...words.normalize("NFKC").matchAll(ADDRESS)].map(([name]) => name.toLowerCase());
  const host = place.slice(place.lastIndexOf("@") + 1).replace(/:\d+$/, "").toLowerCase();
  if (url.protocol === "mailto:") return !/[@.]/.test(words) || words.trim().replace(/^mailto:/i, "") === place ? null : place;
  // A path may hold dots as well, so only the whole address may follow the name of the place
  if (URL.canParse(words.trim()) && new URL(words.trim()).href === url.href) return null;
  return said.every((name) => name === host || `www.${name}` === host) && !/[@\\]|:\/\//.test(words) ? null : place;
}

function Inline({ tokens }: { tokens: Token[] | undefined }) {
  return tokens?.map((token, i) => <Fragment key={i}>{inline(token)}</Fragment>);
}

function inline(token: Token): React.ReactNode {
  switch (token.type) {
    case "text":
    case "escape":
      return "tokens" in token && token.tokens ? <Inline tokens={token.tokens} /> : <Shown>{decode(token.text)}</Shown>;
    case "strong": return <strong><Inline tokens={token.tokens} /></strong>;
    case "em": return <em><Inline tokens={token.tokens} /></em>;
    case "del": return <del><Inline tokens={token.tokens} /></del>;
    case "codespan": return <code><Shown>{token.text}</Shown></code>;
    case "br": return <br />;
    case "checkbox": return token.checked ? "[x] " : "[ ] ";
    case "link": {
      const to = webAddress(token.href);
      // An address in the files of the item, or one that a browser would run
      if (!to) return <><Inline tokens={token.tokens} /> <code className="outside"><Shown>{token.href}</Shown></code></>;
      const real = realPlace(wordsOf(token.tokens), to);
      return <><a href={to} rel="noopener noreferrer nofollow ugc" title={to}><Inline tokens={token.tokens} /></a>{real && <span className="outside"> (leads to <Shown>{real}</Shown>)</span>}</>;
    }
    case "image": return <span className="outside">Image: <Shown>{decode(token.text || token.href)}</Shown></span>;
    default: return <Shown>{token.raw}</Shown>;
  }
}

function Blocks({ tokens }: { tokens: Token[] }) {
  return tokens.map((token, i) => <Fragment key={i}>{block(token)}</Fragment>);
}

function block(token: Token): React.ReactNode {
  switch (token.type) {
    case "space":
    case "def": return null;
    case "heading": {
      // The page has its own first heading
      const Tag = `h${Math.min(token.depth + 1, 6)}` as "h2";
      return <Tag><Inline tokens={token.tokens} /></Tag>;
    }
    case "paragraph": return <p><Inline tokens={token.tokens} /></p>;
    case "code": return <pre tabIndex={0}><code><Shown>{token.text}</Shown></code></pre>;
    case "blockquote": return <blockquote><Blocks tokens={token.tokens ?? []} /></blockquote>;
    case "hr": return <hr />;
    case "list": {
      const { ordered, start, items } = token as Tokens.List;
      const lines = items.map((item, i) => <li key={i}><Blocks tokens={item.tokens} /></li>);
      return ordered ? <ol start={typeof start === "number" ? start : undefined}>{lines}</ol> : <ul>{lines}</ul>;
    }
    case "table": {
      const { header, rows } = token as Tokens.Table;
      return (
        <div className="table" tabIndex={0} role="region" aria-label="Table">
          <table>
            <thead><tr>{header.map((cell, i) => <th key={i}><Inline tokens={cell.tokens} /></th>)}</tr></thead>
            <tbody>{rows.map((row, r) => <tr key={r}>{row.map((cell, i) => <td key={i}><Inline tokens={cell.tokens} /></td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    }
    case "html": return <pre tabIndex={0}><code><Shown>{token.raw.trimEnd()}</Shown></code></pre>;
    default: return inline(token);
  }
}

const HEAD = /^---\r?\n(?:[^]*?\n)?---(?:\r?\n|$)/;

/** The formatted view would end the line there too, and hide the character. */
const LONE_RETURN = /\r(?!\n)/;

/** `whole` is for a text of the operator: there is nothing to download, so its source has no bound. */
export function Markdown({ children, whole = false }: { children: string; whole?: boolean }) {
  // Editors on Windows put a byte order mark in front. It is no part of the first line
  const text = children.replace(/^\ufeff/, "");
  const head = HEAD.exec(text);
  const read = head && readFrontmatter(text);
  const values = read?.value;
  // The header counts too: it is shown above the text
  const hides = LONE_RETURN.test(children);
  const tokens = hides || children.length > MOST_CHARACTERS || !fits([children]) ? null : tokensOf(head ? text.slice(head[0].length) : text);
  if (!tokens) {
    return (
      <>
        <p className="muted">This {whole ? "text" : "file"} {hides ? "has line endings that a formatted view would hide" : "is too long or too complex for a formatted view"}, so here is its source.</p>
        {whole ? <pre className="plain-text" tabIndex={0} aria-label="Source"><Shown>{children}</Shown></pre> : <Lines text={children} label="Source" />}
      </>
    );
  }
  return (
    <div className="markdown">
      {head && !(read && values === null) && (typeof values === "object" && values !== null ? (
        <div className="table" tabIndex={0} role="region" aria-label="Frontmatter">
          <table><tbody>{Object.entries(values).map(([key, value]) => (
            <tr key={key}><th scope="row"><Shown>{key}</Shown></th><td className="plain-text"><Shown>{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</Shown></td></tr>
          ))}</tbody></table>
        </div>
      ) : <pre tabIndex={0}><Shown>{head[0]}</Shown></pre>)}
      <Blocks tokens={tokens} />
    </div>
  );
}
