import type { FileContent } from "../../packages/core/src/paths";
import type { Kind } from "../../packages/core/src/kinds";
import { byHand } from "@/lib/commands";
import { textsOf } from "@/lib/files";
import { Name } from "./text";

/** What stands below a command that installs. `others`: the files of somebody else, and `kind` when it is one item. For instructions the command mostly does not ask (`consentFor` in packages/client). `login` is the command to sign in with, where the own files need it. */
export const InstallNote = ({ login, others, kind }: { login?: string; others: boolean; kind?: Kind }) => (
  <p className="hint">
    {others ? <>The command needs Node 22.21+ or 24.5+, and no account. {kind === "instructions" ? "It lists the files and runs none of them."
      : kind ? "It lists the files and their scripts, asks before the first install, and runs none of them."
      : "It lists the files and their scripts, and runs none of them. It asks before the first install, except for instructions such as AGENTS.md."}</>
      : <>On a new computer, get Node 22.21+ or 24.5+{login && <> and run <code>{login}</code></>} first.</>}
  </p>
);

/** Where the files of the zip belong, for somebody who does not use the command. */
export function ByHand({ kind, files, repositoryPath }: { kind: Kind; files: FileContent[]; repositoryPath?: string | null }) {
  const [place, claude] = byHand({ kind, file: files[0].path, repositoryPath }, textsOf(kind, files).name);
  // A file that only goes into the folder of the project needs no words
  if (!place || place === files[0].path) return null;
  const path = (text: string) => <span className="mono"><Name>{text}</Name></span>;
  return (
    <p className="hint">
      {kind === "skill" ? <>Without the command, unpack the zip into {path(place)} in your project. For Claude Code, use {path(claude)}.</> : <>Without the command, save the file from the zip as {path(place)} in your project.</>}
    </p>
  );
}
