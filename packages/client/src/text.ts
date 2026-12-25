import { HIDDEN } from "../../core/src";

// Text that comes from a server or a repository can move the cursor, hide a
// name or give a command to a CI log. `Line` marks a text where every foreign
// part went through `visible`, so a caller cannot print one that did not.

export type Line = string & { readonly visible: true };

const UNSEEN = new RegExp(`\\p{Cc}|${HIDDEN.source}`, "gu");

/** What gives access: the secret of a token, or of a share link. Also one that was cut or typed in capitals, and whatever stands before it. */
const SECRET = /(lpr?_)[0-9a-f]{16,}[0-9a-z]*/gi;
export const holdsAccess = (text: string): boolean => text.search(SECRET) >= 0;
const redacted = (text: string): string => text.replace(SECRET, "$1…");

/** Control and hidden characters as `\u{hex}`, and no secret of a token or link. A normal space stays. */
export const visible = (text: string): Line => redacted(text).replace(UNSEEN, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`) as Line;

/** Breaks up what a CI log reads as a command. */
export const forCi = (text: string): string => text.replace(/:(?=:)/g, ": ").replace(/##(?=[a-z]*\[)/gi, "## ");

/** A line with every value in it made visible. */
export const line = (parts: TemplateStringsArray, ...values: (string | number)[]): Line =>
  parts.reduce((out, part, i) => out + visible(String(values[i - 1])) + part) as Line;

/** The text of a file, which `json` gives with everything that is in it. */
export class Whole {
  constructor(readonly text: string) {}
}
/**
 * JSON that a terminal, a pipe and a CI log can take. It parses to the same
 * value, but for the secrets of tokens and links outside of a `Whole`.
 */
export const json = (value: unknown, ci: boolean): string => {
  const safe = (_: string, v: unknown): unknown => {
    if (typeof v === "string") return redacted(v);
    if (v instanceof Whole) return v.text;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).map(([key, one]) => [redacted(key), one])) : v;
  };
  const text = JSON.stringify(value, safe, 2).replace(/(?!\n)./gsu, (c) =>
    c.match(UNSEEN) ? [...c].flatMap((x) => Array.from({ length: x.length }, (_, i) => `\\u${x.charCodeAt(i).toString(16).padStart(4, "0")}`)).join("") : c);
  return ci ? text.replaceAll("::", ":\\u003a").replace(/##([a-z]*)\[/gi, "##$1\\u005b") : text;
};

/** The options of a command by their names on the command line. `user` is `-g`. `<…>` in a value is for the person to fill in. */
export type Options = { user?: boolean; what?: string[]; [option: string]: string | string[] | boolean | undefined };
/**
 * One word for bash, zsh and PowerShell, and mostly for cmd too. PowerShell also
 * reads the curly quotes as quotes, a comma as a list and an `@` in front as a name.
 */
const quoted = (word: string): string => {
  if (/^(?!@)[\w@%+=:./~-]+$/.test(word)) return word;
  if (!/["\u201c-\u201e$`\\!]/.test(word)) return `"${word}"`;
  if (!/['\u2018-\u201b]/.test(word)) return `'${word}'`;
  // Both kinds of quotes: nothing fits all of them. PowerShell on Linux and macOS splits the second form, and runs nothing in it
  return process.platform === "win32" ? `'${word.replace(/['\u2018-\u201b]/g, "$&$&")}'` : `'${word.replace(/['\u2018-\u201b]/g, `'"$&"'`)}'`;
};
/** Every command that a message recommends comes from here, so it works as it stands. */
export const commandText = (name: string, { user, what = [], ...options }: Options = {}): Line => {
  const more = Object.entries(options).flatMap(([key, value]) => (!value ? [] : value === true ? [`--${key}`] : [value].flat().flatMap((v) => [`--${key}`, v])));
  return line`\`${["lynxp", name, ...(user ? ["-g"] : []), ...what, ...more].map(quoted).join(" ")}\``;
};

export const listed = (items: readonly string[]): Line => items.map(visible).join(", ") as Line;
export const count = (n: number, one: string, many = `${one}s`): Line => `${n} ${n === 1 ? one : many}` as Line;
export const sizeOf = (bytes: number): Line => (bytes < 1000 ? count(bytes, "byte") : bytes < 1_000_000 ? `${(bytes / 1000).toFixed(1)} kB` : `${(bytes / 1_000_000).toFixed(1)} MB`) as Line;
