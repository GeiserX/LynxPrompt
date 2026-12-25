/**
 * How the CLI writes a file into a project.
 */

import { randomBytes } from "node:crypto";
import { chmod, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/**
 * Write `text` to `file` through a temporary file in the same folder, renamed
 * over it. Another hard link of the old file keeps the old content, and an
 * interrupted write leaves the old file whole. A symlink stays a link: the file
 * it names is replaced. The mode is kept.
 */
export async function replaceFile(file: string, text: string): Promise<void> {
  const target = await realpath(file).catch(() => file);
  const old = await stat(target).catch(() => null);
  if (old && !old.isFile()) return writeFile(target, text, "utf-8"); // --output /dev/stdout
  const temp = join(dirname(target), `.${basename(target).slice(0, 100)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    await writeFile(temp, text, { encoding: "utf-8", flag: "wx" });
    if (old) await chmod(temp, old.mode & 0o7777);
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    // A file mounted on its own (a container) or open in a Windows editor cannot
    // be renamed over. With a single link, writing in place changes only itself.
    if (old?.nlink !== 1 || !["EBUSY", "EPERM", "EACCES", "EXDEV"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      throw error;
    }
    await writeFile(target, text, "utf-8");
  }
}
