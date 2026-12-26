import * as fs from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import spec from "../../../spec/install-paths.json";
import { AGENTS, matches, mayInstall, pathKey, proposePlace, whatOf, type FileContent, type Kind, type Place, type What } from "../../core/src";
import type { Item } from "./api";
import { Root } from "./files";
import { skillName } from "./old";
import { Problem } from "./problem";
import { homeFolder, type Env } from "./settings";
import { commandText, line, listed, type Line, type Options } from "./text";

// Where a command works, and where an item goes in it.

const userPlace = (platform: NodeJS.Platform): Place => (platform === "win32" ? "user on Windows" : "user");

const isSameFolder = (a: string, b: string | null): boolean => {
  try {
    return b !== null && fs.realpathSync.native(a) === fs.realpathSync.native(b);
  } catch {
    return false;
  }
};

/** A project, or the home folder with `-g`. */
export class Workspace {
  private constructor(readonly place: Place, readonly root: Root, readonly folder: string, readonly home: string | null, private readonly cwd: string) {}

  /** The project is the nearest folder with `.lynxprompt` or `.git`, else the folder itself. The home folder is no project. */
  static open(cwd: string, user: boolean, env: Env = process.env, platform: NodeJS.Platform = process.platform): Workspace {
    const home = homeFolder(env, platform);
    if (user) {
      if (!home) throw new Problem("no_folder", line`No home folder was found, so there is no place for -g.`);
      return new Workspace(userPlace(platform), Root.user(home, platform === "win32" ? env.APPDATA : undefined), home, home, cwd);
    }
    let folder = resolve(cwd);
    for (let at = folder; !isSameFolder(at, home); at = dirname(at)) {
      if (fs.existsSync(join(at, ".lynxprompt")) || fs.existsSync(join(at, ".git"))) {
        folder = at;
        break;
      }
      if (dirname(at) === at) break;
    }
    if (isSameFolder(folder, home)) throw new Problem("no_folder", line`This is your home folder, not a project. Use -g for the agent files in your home folder, or change to the folder of a project.`);
    return new Workspace("project", Root.project(folder), folder, home, cwd);
  }

  isHome(folder: string): boolean { return this.home !== null && isSameFolder(folder, this.home); }
  get tracking(): string { return `${this.place === "project" ? "" : "~/"}.lynxprompt/items.json`; }
  /** The name of a place for the approvals: the same one whatever way led to the folder. */
  absolute(target: string): string { return this.root.at(target); }

  /** A path that a person typed, as a target. Null when it lies outside. */
  target(typed: string): string | null {
    const prefix = /^(~|%APPDATA%)\//.exec(typed)?.[0];
    const base = prefix && this.root.bases.get(prefix);
    if (prefix && !base) return null;
    const last = (path: string) => path.slice(dirname(path).length).replace(/^[\\/]/, "");
    const real = (path: string): string => {
      try {
        return fs.realpathSync.native(path);
      } catch {
        return dirname(path) === path ? path : join(real(dirname(path)), last(path));
      }
    };
    const isInside = (path: string) => !["", ".."].includes(path) && !path.startsWith(`..${sep}`) && resolve(path) !== path;
    // A link below the folder stays in the path, so it is refused when the path is used. A link on the way to the folder is fine
    const full = base ? resolve(base, typed.slice(prefix!.length)) : resolve(real(this.cwd), typed);
    // %APPDATA% mostly lies below the home folder, and a place in it has only that one name
    for (const [prefix, folder] of [...this.root.bases].sort(([, a], [, b]) => b.length - a.length)) {
      let inside = relative(folder, full);
      if (!isInside(inside)) inside = relative(folder, join(real(dirname(full)), last(full)));
      if (isInside(inside)) return this.root.withRealFolders(prefix + inside.split(sep).join("/"));
    }
    return null;
  }

  /** The same, and a place outside is refused. */
  inside(typed: string): string {
    const target = this.target(typed);
    if (target === null) throw new Problem("no_place", line`${typed} lies outside of ${this.folder}.`);
    return target;
  }

  /**
   * `commandText` for this place. `at` and `to` are targets, and a person types
   * them from the folder that they are in.
   */
  command(name: string, { at, to, what = [], ...options }: Options & { at?: string; to?: string[] } = {}): Line {
    // A dash at the start would be an option
    const typed = (target: string) => (this.place === "project" ? relative(fs.realpathSync.native(this.cwd), this.root.at(target)).split(sep).join("/").replace(/^(?=-)/, "./") || "." : target);
    return commandText(name, { user: this.place !== "project", what: [...what, ...(at === undefined ? [] : [typed(at)])], to: to?.map(typed), ...options });
  }

  /** The kind of a single file by its place, or nothing where no agent reads one. */
  kindAt(path: string): Exclude<Kind, "skill"> | undefined { return (["agent", "mcp", "instructions"] as const).find((kind) => this.what(kind, path) !== null); }
  what(kind: Kind, path: string, skill?: string): What | null { return whatOf(this.place, kind, path, skill); }

  private get claude(): boolean {
    return (this.place === "project" && (this.root.isFolder(".claude") || this.root.exists("CLAUDE.md"))) || (this.home !== null && fs.existsSync(join(this.home, ".claude")));
  }
  private prefix(path: string): string { return this.place === "project" ? path : `~/${path}`; }

  /** Whether the item may lie at a target: the folder of a skill, or the file. Throws with the reason. */
  check(item: { id: string; kind: Kind; name: string }, files: { path: string }[], target: string, skill: string | undefined): void {
    for (const { path } of files) {
      const full = item.kind === "skill" ? `${target}/${path}` : target;
      if (mayInstall(this.place, item.kind, full, skill)) continue;
      throw new Problem("no_place", item.kind === "skill" && target.split("/").at(-1) !== skill
        ? line`The skill in ${item.name} is called ${skill ?? "nothing"}, and the folder ${target} is not. The folder has to have the name that stands in SKILL.md.`
        : line`${full} is not a place that this client may write for ${item.kind} files. Take one that the agent reads, for example with --for <agent>, or download the item from its web page.`);
    }
  }

  fits(item: Parameters<Workspace["check"]>[0], files: { path: string }[], target: string, skill: string | undefined): boolean {
    return files.every(({ path }) => mayInstall(this.place, item.kind, item.kind === "skill" ? `${target}/${path}` : target, skill));
  }

  /** The places of an item that nobody named. `guessed` is set when the person has to agree to a guess. */
  defaults(item: Item, files: FileContent[], agent: string | undefined): { targets: string[]; guessed: boolean } {
    const skill = item.kind === "skill" ? skillName(files) : undefined;
    const name = files[0].path;
    if (agent !== undefined) return { targets: [this.forAgent(agent, item, name, skill)], guessed: false };
    if (item.kind === "skill") {
      const both = [spec.defaults.skill.always, ...(this.claude ? [spec.defaults.skill.whenPresent["claude-code"]] : [])];
      return { targets: both.map((p) => this.prefix(p.replace("<name>", skill ?? "").replace("/**", ""))), guessed: false };
    }
    if (this.place !== "project") throw new Problem("no_place", line`Say for which agent ${item.name} is: --for ${[...AGENTS.keys()].join(" | ")}. Or name the file with --to.`);
    if (item.repositoryPath !== null) return { targets: [posix.join(item.repositoryPath, name)], guessed: false };
    const target = proposePlace(item.kind, name);
    if (target === null) throw new Problem("no_place", line`Nobody knows the place of ${item.name}. Name the file with --to, for example --to .claude/commands/${name}.`);
    return { targets: [target], guessed: true };
  }

  private forAgent(key: string, item: Item, file: string, skill: string | undefined): string {
    const agent = AGENTS.get(key);
    if (!agent) throw new Problem("usage", line`${key} is not an agent that this client knows. It knows ${listed([...AGENTS.keys()])}.`);
    const patterns = agent.patterns(this.place, item.kind);
    if (item.kind === "skill") {
      const own = patterns.find((p) => p.pattern.endsWith("/<name>/**"));
      if (own) return own.pattern.replace(/^\*\*\//, "").replace("<name>/**", skill ?? "");
    }
    // The place that it has in its repository, when the agent reads that one. Then the plain names, then the folders
    const known = item.repositoryPath ? this.prefix(posix.join(item.repositoryPath, file)) : null;
    const direct = patterns.map(({ what, pattern }) => ({ what, path: pattern.replaceAll("**/", "").replace(/\*(\.[a-z.]+)?$/, (_, end: string | undefined) => (!end || file.endsWith(end) ? file : "")) }));
    const options = [...direct].sort((a, b) => Number(a.what !== "instructions") - Number(b.what !== "instructions")).map((d) => d.path);
    const fits = [known, ...options].find((path): path is string => path !== null && path.split("/").at(-1) === file && patterns.some(({ pattern }) => matches(pattern, path)) && mayInstall(this.place, item.kind, path));
    if (fits) return fits;
    throw new Problem("no_place", line`${agent.name} has no place for ${file} of the kind ${item.kind} ${this.place === "project" ? "in a project" : "in the home folder"}. Name the file with --to.`);
  }
}

/** The project around a folder, or the folder itself. The targets in every result start here. */
export const projectFolder = (cwd: string, env?: Env): string => Workspace.open(cwd, false, env).folder;

/** Two targets are one place on some disk. */
export const samePlace = (a: string, b: string): boolean => pathKey(a) === pathKey(b);
/** One is the other, or lies in it. */
export const overlap = (a: string, b: string): boolean => `${pathKey(a)}/`.startsWith(`${pathKey(b)}/`) || `${pathKey(b)}/`.startsWith(`${pathKey(a)}/`);
