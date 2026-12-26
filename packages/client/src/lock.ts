import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { line, type Line } from "./text";

// One writer at a time in a folder. Each one puts down a file with a name of
// its own and then looks for others. Of two that come at once, the later one
// always sees the earlier one. No name is used twice, so whoever clears the
// file of a dead process can never hit a live one.

/** On Linux two containers can have one host name, and none sees the processes of the other. When Linux does not tell, every process counts as a computer of its own, and no lock is cleared. */
const processes = (): string => {
  try {
    return process.platform === "linux" ? fs.readlinkSync("/proc/self/ns/pid") : "";
  } catch {
    return randomBytes(8).toString("hex");
  }
};
const HOST = createHash("sha256").update(hostname() + processes()).digest("hex").slice(0, 8);
const NAME = /^\.lock-([0-9a-f]{8})-(\d+)-[0-9a-f]{12}$/;

export type Lock = { release(): void };
/** The lock of another command. `text` names it, and says what a person can do about it. */
export type Taken = { text: Line };

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

/**
 * The lock, or the one that is in the way. Never waits. Only the lock of a
 * process that has ended on this computer is cleared. How old a lock is says
 * nothing: a command that slept for a day may still go on.
 */
export function tryLock(folder: string): Lock | Taken {
  const name = `.lock-${HOST}-${process.pid}-${randomBytes(6).toString("hex")}`;
  const own = join(folder, name);
  const release = () => fs.rmSync(own, { force: true });
  fs.closeSync(fs.openSync(own, "wx", 0o600));
  try {
    for (const other of fs.readdirSync(folder)) {
      const [, host, pid] = NAME.exec(other) ?? [];
      const at = join(folder, other);
      const stat = pid === undefined || other === name ? null : lookAt(at);
      // No command makes a folder with such a name
      if (stat === null || stat?.isFile() === false) continue;
      if (host === HOST && !isAlive(Number(pid))) {
        fs.rmSync(at, { force: true });
        continue;
      }
      release();
      return { text: line`${at} is the lock of ${host === HOST ? `the process ${pid}` : "a command on another computer"}${stat ? `, made ${stat.mtime.toISOString()}` : ""}. If no other command of this client is running there, delete that file.` };
    }
  } catch (error) {
    release();
    throw error;
  }
  return { release };
}

/** Null when nothing is there any more. Undefined when Windows does not tell, while a file is being removed. */
function lookAt(path: string): fs.Stats | null | undefined {
  try {
    return fs.lstatSync(path, { throwIfNoEntry: false }) ?? null;
  } catch {
    return undefined;
  }
}

/** How long to wait before the next try. Not the same for two that wait for each other. */
export const nextTry = (): number => 20 + Math.random() * 60;
/** Tells when a command has waited long enough. The clock of the day can jump, and this one cannot. */
export function patience(ms = 5_000): () => boolean {
  const end = performance.now() + ms;
  return () => performance.now() > end;
}
