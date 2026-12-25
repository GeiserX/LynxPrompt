import spec from "../../spec/findings.json";

// How much text of files one view shows. Each line and each hidden character
// costs an element, so a small file could otherwise become a page of many
// megabytes. Every view that shows text of a file counts with this.

const MOST_CHARACTERS = 300_000;
const MOST_LINES = 20_000;
const MOST_HIDDEN = 5_000;
const HIDDEN = new RegExp(spec.hiddenInText, "gu");

/** The room of one view. Each call says how many characters of the next text still fit, and takes that room. */
export function roomFor(): (text: string) => number {
  let [characters, lines, hidden] = [MOST_CHARACTERS, MOST_LINES, MOST_HIDDEN];
  return (text) => {
    if (characters <= 0 || lines <= 0) return 0;
    let end = Math.min(text.length, characters);
    for (let at = text.indexOf("\n"); at >= 0 && at < end; at = text.indexOf("\n", at + 1)) if (--lines <= 0) end = at + 1;
    for (const { index } of text.slice(0, end).matchAll(HIDDEN)) if (--hidden < 0) { end = index; hidden = 0; characters = 0; break; }
    characters -= end;
    return end;
  };
}
/** Whether a view shows all of these texts together. */
export function fits(texts: string[]): boolean {
  const room = roomFor();
  return texts.every((text) => room(text) >= text.length);
}
