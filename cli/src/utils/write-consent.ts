/**
 * What the user is told and asked before a blueprint from the server is written
 * to a file: whether the file can run commands, and hidden characters in it.
 */

import chalk from "chalk";
import prompts from "prompts";
import { commandReason } from "../../../packages/shared/src/repository-path.js";
import type { ProjectFile } from "./blueprint-files.js";
import { describeHiddenUnicode, findHiddenUnicode } from "./hidden-unicode.js";
import { safeText } from "./terminal.js";

/** Ask a yes/no question. Without a terminal to answer in, the answer is no. */
export async function askYesNo(message: string, flag: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    console.log(chalk.yellow(`   Not written: this needs your answer in a terminal, or ${flag}.`));
    return false;
  }
  const { ok } = (await prompts({ type: "confirm", name: "ok", message, initial: false })) ?? {};
  return ok === true;
}

/** Print where the content holds characters a reader cannot see. */
export function warnHiddenUnicode(file: string, content: string): void {
  const hidden = findHiddenUnicode(content);
  if (hidden.length > 0) console.log(chalk.yellow(`⚠ ${describeHiddenUnicode(safeText(file), hidden)}`));
}

/**
 * Whether `content` may be written to `target`. A file that can run commands is
 * named and needs a yes, or --allow-commands; --yes alone does not cover it.
 */
export async function mayWriteCommands(
  target: ProjectFile,
  content: string,
  allowCommands: boolean | undefined
): Promise<boolean> {
  // A symlink inside the project can give a plain name to a settings file
  const reason = commandReason(target.file, content) ?? commandReason(target.realPath, content);
  if (!reason) return true;
  console.log(chalk.yellow(`⚠ ${safeText(target.file)} can run commands on this computer: ${reason}.`));
  if (allowCommands) return true;
  return askYesNo(`Write ${safeText(target.file)}?`, "--allow-commands");
}
