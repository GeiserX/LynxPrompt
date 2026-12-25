/**
 * What the user is told and asked before a blueprint from the server is written
 * to a file: whether the file can run commands, and hidden characters in it.
 * Also records the links the user made themselves, which sync does not ask about.
 */

import fs from "fs";
import path from "path";
import chalk from "chalk";
import prompts from "prompts";
import { approveFile, isFileApproved } from "../config.js";
import { isProtectedPath } from "../../../packages/shared/src/repository-path.js";
import { matchConfigFile, mcpPart, resolveInRoot, type PlannedFile, type ProjectFile } from "./blueprint-files.js";
import { toTrackedPath } from "./blueprint-tracker.js";
import { commandReason } from "./command-reason.js";
import { describeHiddenUnicode, findHiddenUnicode } from "./hidden-unicode.js";
import { safeText } from "./terminal.js";

/** Ask a yes/no question. Without a terminal to answer in, the answer is no. */
export async function askYesNo(message: string, flag: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    console.log(chalk.yellow(`   Skipped: this needs your answer in a terminal, or ${flag}.`));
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
 * Whether `files` may be written: every file one blueprint changes, asked about
 * before the first is written. The ones that can run commands are named and need
 * a yes, or --allow-commands; --yes alone does not cover them.
 */
export async function mayWriteCommands(files: PlannedFile[], allowCommands: boolean | undefined): Promise<boolean> {
  const named: string[] = [];
  for (const { target, text } of files) {
    // A symlink inside the project can give a plain name to a settings file
    const reason = commandReason(target.file, text) ?? commandReason(target.realPath, text);
    if (!reason) continue;
    named.push(safeText(target.file));
    console.log(chalk.yellow(`⚠ ${safeText(target.file)} can run commands on this computer: ${reason}.`));
  }
  if (named.length === 0 || allowCommands) return true;
  return askYesNo(`Write ${named.join(" and ")}?`, "--allow-commands");
}

/**
 * Whether push or sync may replace a blueprint with a file the project links to
 * it. The link can come with the repository, so without an earlier yes on this
 * computer the user is asked. --yes answers for a private or team blueprint; a
 * public one needs an answer in a terminal, or `--force` (push). The caller
 * records the yes with approveFile once the upload succeeded.
 */
export async function mayReplaceBlueprint(
  target: ProjectFile,
  blueprint: { id: string; name: string; visibility: string },
  { yes, force, visibility }: { yes?: boolean; force?: boolean; visibility?: string } = {}
): Promise<boolean> {
  if (force || isFileApproved(blueprint.id, target.realPath)) return true;
  // Public now, public after this push, or a visibility this version does not know
  const isPublic = [blueprint.visibility, visibility ?? "PRIVATE"].some((v) => v !== "PRIVATE" && v !== "TEAM");
  console.log(
    chalk.yellow(
      `⚠ ${target.file}: this project links it to your blueprint "${safeText(blueprint.name)}" (${safeText(blueprint.id)}, ${safeText(String(blueprint.visibility))}).`
    )
  );
  if (yes && !isPublic) return true;
  return askYesNo(
    `Replace the ${isPublic ? "public " : ""}blueprint with ${target.file}, now and later?`,
    isPublic ? `'lynxp push ${target.file} --force' (--yes does not cover a public blueprint)` : "--yes"
  );
}

/**
 * Whether `file`, named by the user, may be read for a push. A link that ends
 * outside the project, in a protected folder or at a file that holds no
 * instructions could send something else than its name says, so the user is told
 * the real file and asked. Without a terminal the answer is no, also with --yes.
 */
export async function mayReadLink(cwd: string, file: string): Promise<boolean> {
  const root = fs.realpathSync(cwd);
  const real = fs.realpathSync(path.resolve(cwd, file));
  const name = path.relative(cwd, path.resolve(cwd, file));
  if (real === path.join(root, name)) return true;
  const inside = path.relative(root, real);
  const outside = inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside);
  if (!outside && !isProtectedPath(inside) && (isPlainText(inside) || isSameConfig(name, inside))) return true;
  console.log(chalk.yellow(`⚠ ${safeText(file)} is a link to ${safeText(outside ? real : inside)}.`));
  return askYesNo("Push the content of that file?", "the real file's path");
}

/** Whether a file name stands for plain instructions, not for a tool's settings. */
const isPlainText = (file: string) => commandReason(file, "") === null;

/**
 * Whether a link and its target are the same kind of config. A file is read by
 * the link's name, so a settings file behind a name that takes the whole file
 * would be sent with every other setting it holds.
 */
function isSameConfig(link: string, target: string): boolean {
  const type = matchConfigFile(target)?.type;
  return type !== undefined && type === matchConfigFile(link)?.type && (mcpPart(target) === null || mcpPart(link) !== null);
}

/** Remember that the user linked this file to this blueprint on this computer. */
export function approveLink(cwd: string, file: string, blueprintId: string): void {
  const target = resolveInRoot(cwd, toTrackedPath(cwd, file));
  if (target) approveFile(blueprintId, target.realPath);
}
