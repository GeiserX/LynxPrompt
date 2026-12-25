import { holdsSecret, reviewOf, type Finding } from "../../packages/core/src/findings";
import type { Kind } from "../../packages/core/src/kinds";
import type { FileContent } from "../../packages/core/src/paths";
import { once } from "./files";

// What in a save looks like a password or a key. Every save and every review of
// the site asks here, so a name, a note and a file count in the same way.

/** What a save sends: the files that really go up, and each text by what a person calls it. */
export type Sending = { kind: Kind; files: FileContent[]; texts: Record<string, string | null | undefined> };
export type Secrets = { findings: Finding[]; texts: string[] };

const looksSecret = ({ fact }: { fact: string }) => fact === "secret_like_text" || fact === "secret_file_name";
const inFiles = once((kind, files) => reviewOf(kind, files, {}).findings.filter(looksSecret));
const ofTexts = (texts: Sending["texts"]) => Object.entries(texts).filter(([, text]) => text && holdsSecret(text)).map(([what]) => what);

/** Null when nothing in it looks like one. */
export function secretsIn(sent: Sending[]): Secrets | null {
  const findings = sent.flatMap(({ kind, files }) => inFiles(kind, files));
  const texts = sent.flatMap(({ files, texts: all }) => [...ofTexts(all), ...(files.some((f) => holdsSecret(f.path)) ? ["The name of a file"] : [])]);
  return findings.length || texts.length ? { findings, texts: [...new Set(texts)] } : null;
}
