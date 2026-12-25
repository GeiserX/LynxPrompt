import { asText, type FileContent } from "../../core/src";
import { line, listed, type Line } from "./text";

/** The values of `[[NAME|default]]`, by name in capitals. */
export type Values = Record<string, string>;

// The same pattern as in 4.x: [[repo_url]] and [[REPO_URL]] are one name
const PLACE = /\[\[([A-Za-z_][A-Za-z0-9_]*)(?:\|((?:(?!\[\[)[\s\S])*?)\]\](?!\])|\]\])/g;

/** Fills in on this machine only. A name without a value and without a default stays as it is. */
export function fill(files: FileContent[], values: Values, tell: (text: Line) => void): FileContent[] {
  const missing = new Set<string>();
  const out = files.map((file) => {
    const text = asText(file.data);
    if (text === null) return file;
    const filled = text.replace(PLACE, (match: string, name: string, fallback: string | undefined) => {
      const key = name.toUpperCase();
      if (Object.hasOwn(values, key)) return values[key];
      if (fallback === undefined) missing.add(key);
      return fallback ?? match;
    });
    return filled === text ? file : { ...file, data: Buffer.from(filled) };
  });
  if (missing.size) tell(line`These names have no value and no default, so they stay as they are: ${listed([...missing])}.`);
  return out;
}
