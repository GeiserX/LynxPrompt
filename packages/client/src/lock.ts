import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

// One writer at a time in a folder. Each one puts down a file with a name of
// its own and then looks for others. Of two that come at once, the later one
// always sees the earlier one. No name is used twice, so whoever clears the
// file of a dead process can never hit a live one.

const HOST = createHash("sha256").update(hostname()).digest("hex").slice(0, 8);
const NAME = /^\.lock-([0-9a-f]{8})-(\d+)-[0-9a-f]{12}$/;
/** Nobody writes for that long. It ends a lock of another machine, and one whose process number was given to a new process. */
const LONGEST_MS = 3_600_000;

export type Lock = { release(): void; held(): boolean };

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

const madeAt = (path: string, now: number): number | undefined => {
  try {
    return fs.lstatSync(path, { throwIfNoEntry: false })?.mtimeMs;
  } catch {
    // Windows does not tell while the file is being removed. The next try will see
    return now;
  }
};

/** The lock, or the file of the process that has it. Never waits. */
export function tryLock(folder: string): Lock | { by: string } {
  const name = `.lock-${HOST}-${process.pid}-${randomBytes(6).toString("hex")}`;
  const own = join(folder, name);
  const release = () => fs.rmSync(own, { force: true });
  fs.closeSync(fs.openSync(own, "wx", 0o600));
  try {
    // The clock of the disk, for both files
    const now = fs.statSync(own).mtimeMs;
    for (const other of fs.readdirSync(folder)) {
      const [, host, pid] = NAME.exec(other) ?? [];
      const at = join(folder, other);
      const made = pid === undefined || other === name ? undefined : madeAt(at, now);
      if (made === undefined) continue;
      if ((host === HOST && !isAlive(Number(pid))) || now - made > LONGEST_MS) fs.rmSync(at, { force: true });
      else {
        release();
        return { by: at };
      }
    }
  } catch (error) {
    release();
    throw error;
  }
  return { release, held: () => fs.existsSync(own) };
}

/** How long to wait before the next try. Not the same for two that wait for each other. */
export const nextTry = (): number => 20 + Math.random() * 60;
export const PATIENCE_MS = 5_000;
