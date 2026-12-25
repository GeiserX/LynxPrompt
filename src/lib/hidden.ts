import spec from "../../spec/findings.json";

// Characters that nobody sees, as spec/findings.json lists them. Text from an
// uploaded file or a name is shown through these pieces, so they become visible.

const HIDDEN = new RegExp(spec.hiddenInText, "gu");

export type Piece = { text: string } | { hidden: string };

export const codeOf = (character: string) => `U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;

export function pieces(text: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const match of text.matchAll(HIDDEN)) {
    if (match.index > at) out.push({ text: text.slice(at, match.index) });
    out.push({ hidden: codeOf(match[0]) });
    at = match.index + match[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** For a plain string, like the title of a page. */
export const visible = (text: string) => pieces(text).map((p) => ("text" in p ? p.text : `[${p.hidden}]`)).join("");

/** Each hidden character costs an element of its own. */
export function manyHidden(text: string, most: number): boolean {
  let n = 0;
  for (const _ of text.matchAll(HIDDEN)) if (++n > most) return true;
  return false;
}
