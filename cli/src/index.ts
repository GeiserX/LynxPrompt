import { parseArgs, styleText, type ParseArgsConfig } from "node:util";
import { check, commandText, diff, forCi, hasLinks, json, line, listed, login, logout, Problem, pull, push, PushStopped, Settings, status, visible, count, type Checked, type ItemDiff, type ItemStatus, type Line, type Pushed, type Ui, type Values } from "../../packages/client/src";
import { serveMcp } from "./mcp";

const VERSION = process.env.LYNXP_VERSION ?? "0.0.0";
const USER_AGENT = `lynxp/${VERSION}`;

type Flags = NonNullable<ParseArgsConfig["options"]>;
type GivenFlags = Record<string, string | boolean | (string | boolean)[] | undefined>;
type Command = {
  about: string;
  usage: string;
  flags: Record<string, Flags[string] & { about: string; value?: string }>;
  noArguments?: true;
  /** What the help says below the options. */
  more?: string;
  run(args: string[], flags: GivenFlags, out: Out): Promise<number>;
};

const EXIT = { clean: 0, differences: 1, failed: 2, interrupted: 130 };
const GLOBAL = {
  json: { type: "boolean", about: "Print the result as JSON" },
  help: { type: "boolean", short: "h", about: "Show this help" },
} as const satisfies Command["flags"];
const USER = { user: { type: "boolean", short: "g", about: "Use the agent files in your home folder, not a project" } } as const;
const YES = { type: "boolean", short: "y" } as const;

// ---- output

const isOn = (value: string | undefined) => value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";
const CI = ["CI", "GITHUB_ACTIONS", "TF_BUILD"].some((name) => isOn(process.env[name]));
const COLOR = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && process.env.TERM !== "dumb";

/** Results go to stdout. Questions, progress and errors go to stderr, so `--json` stays JSON. */
class Out {
  constructor(readonly json: boolean) {}
  say(text: Line): void { if (!this.json) process.stdout.write(`${CI ? forCi(text) : text}\n`); }
  note(text: Line): void { process.stderr.write(`${CI ? forCi(text) : text}\n`); }
  result(value: object): void { if (this.json) process.stdout.write(`${json({ ok: true, ...value }, CI)}\n`); }
  readonly ui: Ui = {
    tell: (text) => this.note(text),
    ask: async (question, about, signal) => {
      if (!process.stdin.isTTY || !process.stderr.isTTY) return null;
      about.forEach((text) => this.note(text));
      const { createInterface } = await import("node:readline");
      const prompt = createInterface({ input: process.stdin, output: process.stderr, signal });
      return new Promise((done) => {
        // Ctrl-C, the end of the input and a stop are a no
        prompt.on("close", () => done(false));
        prompt.question(`${question} [y/N] `, (answer) => {
          done(/^y(es)?$/i.test(answer.trim()));
          prompt.close();
        });
      });
    },
  };
}
const contextOf = (out: Out) => ({ ui: out.ui, settings: new Settings(), userAgent: USER_AGENT });
const colored = (color: "red" | "green" | "cyan" | "bold", text: Line): Line => (COLOR ? (styleText(color, text) as Line) : text);

// ---- commands

const whereOf = (flags: GivenFlags) => ({ cwd: process.cwd(), user: flags.user === true });
const nothingLinked = (flags: GivenFlags) => line`Nothing is linked here. Get an item with ${commandText("pull", { user: flags.user === true, what: ["<item or collection>"] })}, or send one with ${commandText("push", { user: flags.user === true, what: ["<place>"] })}.`;

function valuesOf(given: unknown): Values | undefined {
  if (!Array.isArray(given)) return undefined;
  return Object.fromEntries(given.map((pair: string) => {
    const at = pair.indexOf("=");
    const name = pair.slice(0, at).toUpperCase();
    if (at < 1 || !/^[A-Z_][A-Z0-9_]*$/.test(name)) throw new Problem("usage", line`--vars takes NAME=value, not ${pair}. Repeat it for more names.`);
    return [name, pair.slice(at + 1)];
  }));
}

const COMMANDS: Record<string, Command> = {
  login: {
    about: "Sign in this machine", usage: "login [--server <address>]", noArguments: true,
    flags: {
      server: { type: "string", value: "address", about: "The server, https://lynxprompt.com at first. Later commands use it too" },
      "read-only": { type: "boolean", about: "This machine may only read" },
      collection: { type: "string", value: "id", about: "This machine may use one collection only" },
      days: { type: "string", value: "number", about: "Days until the login ends, 30 by default and 365 at most" },
      "no-browser": { type: "boolean", about: "Print the address and do not open a browser" },
    },
    async run(_, flags, out) {
      // Ctrl-C ends a token that is on its way before the program ends. A second one does not wait for that
      const stop = new AbortController();
      const onInterrupt = () => {
        if (stop.signal.aborted) process.exit(EXIT.interrupted);
        stop.abort();
      };
      process.on("SIGINT", onInterrupt);
      const done = await login(contextOf(out), {
        server: flags.server as string | undefined, readOnly: flags["read-only"] === true, collection: flags.collection as string | undefined,
        ...(flags.days !== undefined && { days: Number(flags.days) }), browser: flags["no-browser"] !== true, signal: stop.signal,
      }).finally(() => process.off("SIGINT", onInterrupt));
      out.say(line`Signed in at ${done.server}. This machine may ${done.role === "read" ? "read" : "read and write"} ${done.collectionId ? `the collection ${done.collectionId}` : "all collections"} until ${done.expiresAt.slice(0, 10)}.`);
      out.result(done);
      return EXIT.clean;
    },
  },
  logout: {
    about: "Sign out this machine and revoke its login on the server", usage: "logout", noArguments: true,
    flags: { local: { type: "boolean", about: "Forget the login here even if the server cannot be reached" } },
    async run(_, flags, out) {
      const done = await logout(contextOf(out), { local: flags.local === true });
      out.say(done.revoked ? line`Signed out of ${done.server}. A browser that is signed in stays signed in.` : line`The login is forgotten on this machine, but it still works. Revoke it at ${done.server}/settings.`);
      out.result(done);
      return EXIT.clean;
    },
  },
  pull: {
    about: "Bring linked files up to date, or install something", usage: "pull [<item, collection, address or linked place> ...]",
    flags: {
      ...USER,
      to: { type: "string", multiple: true, value: "place", about: "Where the item goes: the folder of the skill, or the file. Repeat it for copies" },
      for: { type: "string", value: "agent", about: "The agent to install for, such as claude-code, codex or cursor. The item goes where that agent reads it" },
      vars: { type: "string", multiple: true, value: "NAME=value", about: "Fill in [[NAME]] on this machine. Repeat it for more names" },
      replace: { type: "boolean", about: "Replace the files here with the server's" },
      keep: { type: "boolean", about: "Keep the files that you changed here, and take the others from the server. The next push saves yours on top of them" },
      "allow-commands": { type: "boolean", about: "Install someone else's files without asking. Name the exact version: <item>@<version>" },
      yes: { ...YES, about: "Do not ask before deleting files that the new version no longer has, or before following a renamed skill" },
    },
    async run(what, flags, out) {
      const items = await pull(contextOf(out), {
        ...whereOf(flags), what, to: flags.to as string[] | undefined, agent: flags.for as string | undefined, values: valuesOf(flags.vars),
        replace: flags.replace === true, keep: flags.keep === true, allowCommands: flags["allow-commands"] === true, yes: flags.yes === true,
      });
      for (const { result, name, kind, version, targets, written, removed } of items) {
        const title = line`${name ?? targets[0]} (${kind}, version ${version})`;
        if (result === "installed" || result === "updated" || result === "kept") {
          out.say(result === "kept" ? line`Kept your files of ${title}. The next push sends them.` : line`${result === "installed" ? "Installed" : "Updated"} ${title}`);
          if (result === "kept" && written.length + removed.length) out.say(line`  Taken from the server:`);
          written.forEach((path) => out.say(line`  ${path}`));
          removed.forEach((path) => out.say(line`  ${path} (deleted)`));
        }
      }
      const same = items.filter((i) => i.result === "unchanged").length;
      if (same) out.say(line`${count(same, "item is", "items are")} up to date.`);
      out.result({ items });
      return EXIT.clean;
    },
  },
  push: {
    about: "Save changed files as a new version, or send something new", usage: "push [<folder of a skill or file> ...]",
    flags: {
      ...USER,
      collection: { type: "string", value: "name or id", about: "The collection for a new item, Personal by default" },
      item: { type: "string", value: "id", about: "The item that this place belongs to, when it is not linked" },
      note: { type: "string", short: "m", value: "text", about: "A note for the new version" },
      yes: { ...YES, about: "Do not ask about deleted files, text or file names that look like a secret, a moved item, or changes in the other copies" },
    },
    async run(what, flags, out) {
      const { pushed, refused } = await push(contextOf(out), {
        ...whereOf(flags), what, item: flags.item as string | undefined, collection: flags.collection as string | undefined, note: flags.note as string | undefined, yes: flags.yes === true,
      });
      sayPushed(pushed, out);
      if (!pushed.length && !refused.length) out.say(line`Nothing to push.`);
      refused.forEach((problem) => out.note(problem.line));
      if (out.json) process.stdout.write(`${json({ ok: !refused.length, items: pushed, refused: refused.map(errorOf) }, CI)}\n`);
      return refused.length ? EXIT.failed : EXIT.clean;
    },
  },
  status: {
    about: "Show what differs between here and the server", usage: "status", noArguments: true, flags: { ...USER },
    async run(_, flags, out) {
      const found = await status(contextOf(out), whereOf(flags));
      out.say(line`${found.server}, ${found.readLink ? "with a read link" : !found.signedIn ? "without a login" : found.account === null ? "signed in" : `signed in as ${found.account}`}`);
      found.items.forEach((item) => sayStatus(item, out));
      found.old.forEach((o) => out.say(o.note));
      if (!found.items.length && !found.old.length) out.say(nothingLinked(flags));
      out.result(found);
      return found.clean ? EXIT.clean : EXIT.differences;
    },
  },
  diff: {
    about: "Compare files here with the current version on the server", usage: "diff [<linked place or item> ...]", flags: { ...USER },
    async run(what, flags, out) {
      const items = await diff(contextOf(out), { ...whereOf(flags), what });
      items.forEach((item) => sayDiff(item, out));
      if (!items.length) out.say(hasLinks(whereOf(flags)) ? line`No differences.` : nothingLinked(flags));
      out.result({ items });
      return EXIT.clean;
    },
  },
  check: {
    about: "Check files here without the network", usage: "check [<place> ...]", flags: { ...USER },
    async run(what, flags, out) {
      const places = check({ ...whereOf(flags), what });
      // A gate that looked at nothing must not pass
      if (!places.length) throw new Problem("nothing", line`No agent reads anything here, so nothing was checked. Run it in the folder of a project, or name a place.`);
      const bad = places.filter(isBad);
      places.forEach((place) => sayChecked(place, out));
      out.say(line`${count(places.length, "place", "places")} checked, ${bad.length} with problems or changes.`);
      out.result({ clean: !bad.length, places });
      return bad.length ? EXIT.differences : EXIT.clean;
    },
  },
  mcp: {
    about: "Serve your library to an agent over MCP, on stdin and stdout", usage: "mcp [--write]", noArguments: true,
    flags: { write: { type: "boolean", about: "Also let the agent save items (save_item)" } },
    more: `Add this entry to the MCP file of the agent, for example .mcp.json in the project:

  { "mcpServers": { "lynxprompt": { "command": "npx", "args": ["-y", "lynxprompt", "mcp"] } } }

More: https://github.com/GeiserX/LynxPrompt/blob/main/cli/README.md#mcp`,
    async run(_, flags, out) {
      // It speaks JSON by itself, and its answers have another form
      if (process.argv.includes("--json")) throw new Problem("usage", line`mcp does not take --json. See lynxp mcp --help.`);
      await serveMcp(contextOf(out), { write: flags.write === true, version: VERSION });
      return EXIT.clean;
    },
  },
};

function sayPushed(pushed: Pushed[], out: Out): void {
  for (const { result, id, name, kind, version, sent, deleted } of pushed) {
    out.say(line`${result === "created" ? "Created" : result === "saved" ? "Saved" : "Nothing to send for"} ${name} (${kind}, version ${version}, ${id})`);
    sent.forEach((path) => out.say(line`  ${path}`));
    deleted.forEach((path) => out.say(line`  ${path} (deleted)`));
  }
}
function sayStatus({ name, kind, targets, version, currentVersion, local, server, files, notes, clean }: ItemStatus, out: Out): void {
  const states: string[] = [];
  if (local === "copies differ") states.push("the copies differ");
  else if (local !== "unchanged") states.push(local === "missing" ? "missing here" : "changed here");
  if (server === "newer") states.push(`version ${currentVersion} on the server, ${version} here`);
  if (server === "older") states.push(`only version ${currentVersion} on the server, ${version} here`);
  if (server === "gone") states.push("not shown by the server");
  out.say(line`${clean ? "=" : "!"} ${name ?? targets[0]} (${kind}): ${states.join(", ") || "up to date"}`);
  if (name !== null) out.say(line`    at ${targets.join(", ")}`);
  files.forEach((f) => out.say(line`    ${f.path} (${f.state})`));
  notes.forEach((note) => out.say(line`    ${note}`));
}
/** The lines of one side of a hunk, as `patch` wants them: the first one and how many. Without a line, it is the one before. */
const range = (first: number, lines: { sign: string }[], other: string): string => {
  const count = lines.filter((l) => l.sign !== other).length;
  return `${count ? first : first - 1},${count}`;
};
function sayDiff({ name, version, target, files, unavailable, note }: ItemDiff, out: Out): void {
  if (unavailable) return out.say(note ?? line`${target}: not compared, because the server does not show this item to you.`);
  out.say(colored("bold", line`${name!}, version ${version!} on the server against ${target} here`));
  for (const { path, state, facts, hunks } of files) {
    out.say(line`${path}: ${state === "execute bit" ? "only the execute permission differs" : state}`);
    if (facts) out.say(facts);
    if (state === "execute bit") continue;
    if (!hunks) out.say(line`    not text, or too different to show line by line`);
    for (const { from, to, lines } of hunks ?? []) {
      out.say(colored("cyan", line`@@ -${range(from, lines, "+")} +${range(to, lines, "-")} @@`));
      for (const { sign, text, noNewline } of lines) {
        const shown = line`${sign}${text}`;
        out.say(sign === " " ? shown : colored(sign === "-" ? "red" : "green", shown));
        if (noNewline) out.say("\\ No newline at end of file" as Line);
      }
    }
  }
}
const isBad = ({ problems, changes }: Checked) => problems.length > 0 || changes !== null;
function sayChecked(place: Checked, out: Out): void {
  const { target, kind, problems, changes, notes } = place;
  out.say(line`${isBad(place) ? "!" : "="} ${target} (${kind})`);
  problems.forEach((text) => out.say(line`    ${text}`));
  if (changes) out.say(line`    ${changes.note}`);
  notes.forEach((text) => out.say(line`    ${text.trim()}`));
}

// ---- names of 4.x

const OLD: Record<string, string> = {
  wizard: "The wizard is gone. Write the file yourself or with your agent, then send it with lynxp push <file>.",
  init: "There is nothing to set up. Send a file with lynxp push <file>, or get one with lynxp pull <item>.",
  analyze: "analyze is gone. lynxp check looks at the files that agents read here.",
  convert: "convert is gone. Most agents read AGENTS.md and .agents/skills, so one file is enough.",
  merge: "merge is gone. Bring the files together by hand, then send them with lynxp push <file>.",
  import: "import is now lynxp push <file or folder>.",
  search: "search is now on the website of your server, and for agents in lynxp mcp.",
  list: "list is now lynxp status for what is linked here, and the library on the website for the rest.",
  hierarchies: "Hierarchies are collections now. Get a whole one with lynxp pull <collection>.",
  link: "link is now lynxp push <place> --item <id>, or lynxp pull <id> --to <place>.",
  unlink: "unlink is gone. Remove the entry from .lynxprompt/items.json.",
  sync: "sync is now lynxp pull, then lynxp push.",
  whoami: "whoami is gone. lynxp status shows the server and whether this machine is signed in.",
  config: "config is gone. Choose a server with lynxp login --server <address>.",
};

// ---- start

const errorOf = ({ code, line: message, details }: Problem) => ({ code, message, details });

function help(name?: string): Line {
  const rows = (list: [string, string][]) => {
    const width = Math.max(...list.map(([left]) => left.length));
    return list.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`).join("\n");
  };
  const flags = (all: Command["flags"]) => rows(Object.entries(all).map(([key, f]) => [`${f.short ? `-${f.short}, ` : ""}--${key}${f.value ? ` <${f.value}>` : ""}`, f.about]));
  if (name) return `Usage: lynxp ${COMMANDS[name].usage}\n\n${COMMANDS[name].about}.\n\n${flags({ ...COMMANDS[name].flags, ...(name === "mcp" ? { help: GLOBAL.help } : GLOBAL) })}${COMMANDS[name].more ? `\n\n${COMMANDS[name].more}` : ""}` as Line;
  return `lynxp ${VERSION}: keep, version and share the files that steer coding agents

Usage: lynxp <command> [options]

${rows(Object.entries(COMMANDS).map(([key, c]) => [key, c.about]))}

lynxp <command> --help shows the options of a command. All commands but mcp take --json.
Exit codes: 0 done, 1 status or check found differences, or check found a problem or nothing to check, 2 failed, or nobody answered a question.
Environment variables: LYNXPROMPT_API_URL, LYNXPROMPT_TOKEN (only together with LYNXPROMPT_API_URL) and LYNXPROMPT_CONFIG_DIR.` as Line;
}

function sayHelp(name: string | undefined, out: Out): void {
  out.say(help(name));
  out.result({ help: help(name) });
}

/** The command of that name, or what to use in its place. */
function commandOf(name: string): Command {
  if (Object.hasOwn(OLD, name)) throw new Problem("old_command", visible(OLD[name]));
  if (!Object.hasOwn(COMMANDS, name)) throw new Problem("usage", line`${name} is not a command. The commands are ${listed(Object.keys(COMMANDS))}.`);
  return COMMANDS[name];
}

async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv[0] === "--json" ? argv.slice(1) : argv;
  // Before anything can go wrong, so an error comes as JSON too
  const out = new Out(argv.includes("--json") && name !== "mcp");
  try {
    if (name === undefined || name === "help" || name === "--help" || name === "-h") {
      if (name === undefined && out.json) throw new Problem("usage", line`No command was named. The commands are ${listed(Object.keys(COMMANDS))}.`);
      const about = rest.find((word) => !word.startsWith("-") && word !== "help");
      if (about !== undefined) commandOf(about);
      sayHelp(about, out);
      return name === undefined ? EXIT.failed : EXIT.clean;
    }
    if (name === "--version" || name === "-V" || name === "-v" || name === "version") {
      out.say(line`${VERSION}`);
      out.result({ version: VERSION });
      return EXIT.clean;
    }
    const command = commandOf(name);
    let parsed: { values: GivenFlags; positionals: string[] };
    try {
      parsed = parseArgs({ args: rest, options: { ...command.flags, ...GLOBAL }, allowPositionals: true, strict: true }) as typeof parsed;
    } catch (error) {
      throw new Problem("usage", line`${(error as Error).message.split(". ")[0]}. See lynxp ${name} --help.`);
    }
    if (parsed.values.help) {
      sayHelp(name, out);
      return EXIT.clean;
    }
    if (command.noArguments && parsed.positionals.length) throw new Problem("usage", line`lynxp ${name} takes no arguments, but got ${parsed.positionals[0]}. See lynxp ${name} --help.`);
    if (parsed.positionals.includes("")) throw new Problem("usage", line`An argument is empty. See lynxp ${name} --help.`);
    return await command.run(parsed.positionals, parsed.values, out);
  } catch (error) {
    const problem = error instanceof Problem ? error : new Problem("internal", line`Unexpected error in lynxp: ${error instanceof Error ? error.message : String(error)}. Please report it at https://github.com/GeiserX/LynxPrompt/issues.`);
    // What was done before it stopped is part of the answer
    const partial = problem instanceof PushStopped ? { at: problem.at, items: problem.pushed, refused: problem.refused.map(errorOf) } : {};
    if (problem instanceof PushStopped) {
      sayPushed(problem.pushed, out);
      problem.refused.forEach((r) => out.note(r.line));
      out.note(line`Stopped at ${problem.at ?? ""}:`);
    }
    problem.line.split("\n").forEach((text) => out.note(text as Line));
    if (out.json) process.stdout.write(`${json({ ok: false, error: errorOf(problem), ...partial }, CI)}\n`);
    return problem.code === "nothing" ? EXIT.differences : EXIT.failed;
  }
}

// A reader that has seen enough closes the pipe, as `| head` does
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(EXIT.clean);
  process.stderr.write(line`The output cannot be written (${error.code ?? error.message}), so it is not complete.\n`);
  process.exit(EXIT.failed);
});
// Nobody can be told any more, and the exit code still counts
process.stderr.on("error", () => {});
main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
