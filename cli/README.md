# lynxp

`lynxp` keeps the files that steer coding agents on a LynxPrompt server: skills, instructions such as `AGENTS.md`, agents and MCP configurations. It sends them, brings them to other projects and machines, and shows what changed.

It needs Node 22 from 22.21 on, or Node 24.5 or newer. Without Node, take one of the ready-made programs of a [release](https://github.com/GeiserX/LynxPrompt/releases). The package installs nothing else. It sends no usage data and calls no AI service.

```bash
npm install -g lynxprompt                     # macOS, Linux and Windows
brew install GeiserX/lynxprompt/lynxprompt    # macOS and Linux
choco install lynxprompt                      # Windows
sudo snap install lynxprompt                  # Linux, without -g: a snap may not read hidden folders in your home
```

`npx lynxprompt <command>` works without installing. `lynxprompt` and `lynxp` are the same program.

Version 5 of `lynxp` needs a server of version 5. If you used 4.x before, read [From 4.x](#from-4x).

## Start

```bash
lynxp login                                   # opens the browser
lynxp push .claude/skills/tidy-notes          # sends a skill
cd ../other-project
lynxp pull tidy-notes                         # installs it there
lynxp status                                  # what differs between here and the server
```

`push` and `pull` link the place to the item in `.lynxprompt/items.json`. Commit that file to share the links with your team. It holds no token.

## Commands

| Command | What it does |
|---|---|
| `lynxp login` | Signs in this machine |
| `lynxp logout` | Ends the login of this machine, on the server first |
| `lynxp push [<place> ...]` | Saves changed files as a new version, or sends something new |
| `lynxp pull [<what> ...]` | Brings linked files up to date, or installs something |
| `lynxp status` | Shows what differs between here and the server |
| `lynxp diff [<what> ...]` | Compares files here with the current version on the server |
| `lynxp check [<place> ...]` | Checks files here without the network |
| `lynxp mcp` | Serves your library to an agent over MCP |

`lynxp <command> --help` shows every option. `push`, `pull`, `status`, `diff` and `check` work in the project around the current folder. With `-g` they work with the files of your own agents in your home folder.

### login

```bash
lynxp login --server https://lynxprompt.example    # a server of your own, kept for later commands
lynxp login --read-only --days 90
lynxp login --collection <id>                      # this machine may use one collection only
```

`lynxp` shows a code and opens the page where you confirm it. `--no-browser` only prints the address. The address has to start with `https://`. Plain `http://` works for this computer, and for a private network after you said yes once.

### push

```bash
lynxp push                                    # every linked item with changes
lynxp push AGENTS.md -m "Shorter"             # one item, with a note for the version
lynxp push .agents/skills/tidy --collection Work
```

A new item is private and goes to your Personal collection, unless you name another one. A place has to be one that an agent reads, such as `AGENTS.md`, `.claude/skills/<name>`, `.cursor/rules/<name>.mdc` or `.mcp.json`.

- When someone saved another version meanwhile, nothing is sent. `lynxp pull` brings the two together.
- `lynxp` names every file that goes up for the first time.
- Files that you deleted, and text that looks like a password or key, need a yes. So do file names that mostly stand for one, such as `.env` or `id_ed25519`. `--yes` gives it.
- When an item lies at several places, the other copies follow, and `lynxp` names every file that it writes there. It needs a yes too when it replaces or deletes files of yours there, or changes who can execute one. A file that you changed in another copy is never deleted.
- When the server has no room for an upload, `lynxp` waits as long as the server says, 90 seconds at most. When an answer gets lost on the way, `lynxp` looks whether the item was saved. If it cannot find out, it says so. Run the same command again: it looks first and saves nothing twice.
- A collection that is public takes no push. Save there on the web page, where you see what everyone will be able to read.

### pull

```bash
lynxp pull                                    # everything that is linked here
lynxp pull tidy-notes                         # an item of yours by its name or id
lynxp pull Work                               # a whole collection
lynxp pull https://lynxprompt.example/c/<collection>/<item>   # the address of its page
lynxp pull 'https://lynxprompt.example/share#lpr_…'   # a read link, in quotes and as the first argument
lynxp pull tidy --for claude-code             # at the place that this agent reads
lynxp pull tidy --to .claude/skills/tidy --to .agents/skills/tidy
```

- An address chooses the server for this one command and is not kept. `lynxp` sends the login that it has for that server, or none. A private item needs `lynxp login --server <address>` first. One command, and one folder, works with one server.
- Files that you changed are never replaced without your word. `--replace` takes the files of the server. Without a name it skips items where only you changed something. To undo your changes, name the item: `lynxp pull tidy-notes --replace`. `--keep` keeps yours as a change on top of the version of the server.
- A file that you changed is never deleted. When the new version no longer has it, `lynxp` stops and names it.
- When the server has an older version than your link, `lynxp` stops too. Go on with `--keep` or `--replace`.
- When a skill got another name on the server, `lynxp` asks before it moves the link to the new folder. The old folder stays as it is. To choose the place yourself, use `--to`.
- Files of someone else can run on your machine. `lynxp` lists them and asks before it writes the first one, and again for every new version. Without a login, every item counts as one of someone else. In a script, name the exact version: `lynxp pull <id>@<version> --allow-commands`.
- `[[NAME]]` in a text is filled in with `--vars NAME=value`. The values stay on this machine. `.lynxprompt/items.json` lists the places that may hold them, never the values, and nothing from there is pushed. To go on without the values, run `lynxp pull <item> --replace` without `--vars`. It writes the files of the server over every copy. To send such a file on purpose, copy it to another place.
- `pull` writes everything or nothing. If the disk stops it in the middle, it names the files that are done, and each of them is whole.
- `--yes` deletes files that the new version no longer has, and moves the link of a skill that got another name. `lynxp` still names them first. It answers nothing else.
- Two commands never write in one folder at the same time. The second one waits a moment and then stops with the code `busy`. It names the lock file. Delete that file when no other command runs, for example after a restart of another computer that uses the same folder.

### status, diff and check

`status` changes nothing. `diff` shows the server with `-` and your files with `+`. `check` finds files that an agent or the server would not take, and hidden characters, which an agent reads and a person does not see. It also names scripts, and text that looks like a password or key, but these do not make it fail. It needs no login and no network, so it fits in a CI job. Without a place it looks at everything that is linked, at the folders of the agents, and at files such as `AGENTS.md` in every folder without a dot. To check a file in another folder with a dot, name it.

### mcp

`lynxp mcp` is an MCP server on standard input and output. It offers `search` and `get_item`. With `--write` it also offers `save_item`, which can make private items and new versions, and refuses text and file names that look like a password or key. Each item comes with its `address`. `lynxp pull <address>` installs it from the same server, whatever server your terminal uses.

```json
{ "mcpServers": { "lynxprompt": { "command": "npx", "args": ["-y", "lynxprompt", "mcp"] } } }
```

It uses the login of this machine. Without one it finds public items.

## In scripts

| Exit code | Meaning |
|---|---|
| 0 | Done, or nothing to do |
| 1 | `status` or `check` found differences, or `check` found a problem or nothing to check |
| 2 | The command failed, or stopped at a question that nobody answered |

Without a terminal, the answer to every question is no. The message then has the whole command that says yes.

Every command but `mcp` takes `--json`. It prints one JSON object to standard output, and messages go to standard error. The object has `"ok": true` and the result. A command that failed prints `"ok": false` and an `error` with `code`, `message` and `details`. The codes do not change between minor versions. `lynxp --help --json` gives `help`, and `lynxp --version --json` gives `version`.

Secrets of tokens and read links never appear in the output. They show as `lp_…` and `lpr_…`.

| Command | Fields of the result |
|---|---|
| `login` | `server`, `role`, `collectionId`, `expiresAt` |
| `logout` | `server`, `revoked` |
| `push` | `items` and `refused`. Each refused item has `code`, `message` and `details`. With one refused item `ok` is `false`, and the other items are saved. A push that stopped in the middle has `error`, `at` for the place where it stopped, and the same two lists |
| `pull` | `items` with `result`, `version`, `targets`, `written` and `removed` |
| `status` | `clean`, `server`, `signedIn`, `items`, and `old` for links of 4.x. Each item has `local` (`unchanged`, `changed`, `missing` or `copies differ`) and `server` (`same`, `newer`, `older` or `gone`) |
| `diff` | `items` with `files`, and `hunks` for text. A line with `noNewline` is the last one of a file without a line end. An item with `unavailable` was not compared, because the server does not show it |
| `check` | `clean` and `places` with `problems`, `changes` and `notes`. `changes` has the `files` that differ from the linked version, and is `null` without one. A place with problems or changes is not clean. When there is nothing to check, `ok` is `false` and the `code` is `nothing` |

| Variable | What it does |
|---|---|
| `LYNXPROMPT_TOKEN` | A token to use in place of the saved login. It needs `LYNXPROMPT_API_URL`, so it never goes to another server |
| `LYNXPROMPT_API_URL` | The server of this command, for example `https://lynxprompt.example` |
| `LYNXPROMPT_CONFIG_DIR` | The folder for the login and your answers |
| `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` | The proxy |
| `NO_COLOR` | No colours |

```yaml
# A CI job that fails when the files of the agents are broken
- run: npx -y lynxprompt@5 check
```

## What it keeps on your machine

The login and your answers lie in `~/.config/lynxprompt`, or in `%APPDATA%\lynxprompt` on Windows, and only you can read them. An answer counts for one server, one item and one folder, and apart for receiving and for sending. So a link that comes with a repository does nothing until you said yes to it on your machine.

`lynxp` writes only below the project, or below the folders of your agents with `-g`, and only at [places that an agent reads](https://github.com/GeiserX/LynxPrompt/blob/main/spec/install-paths.md). It writes through no symbolic link.

## From 4.x

- `lynxp` uses the login of 4.x until you run `lynxp login`. `lynxp logout` ends it on the server too.
- Links in `.lynxprompt/blueprints.yml` move to `.lynxprompt/items.json` with the next `pull` or `push`. `lynxp` compares each file with the server first and asks once. It never changes the old file.
- The commands `wizard`, `init`, `analyze`, `convert`, `merge`, `import`, `search`, `list`, `hierarchies`, `link`, `unlink`, `sync`, `whoami` and `config` are gone. Each of them prints one line that says what to use now.

## Use it from a program

The package also holds the client itself, as `lynxprompt/client`. [Its page](https://github.com/GeiserX/LynxPrompt/blob/main/packages/client/README.md) has an example.

## Licence

AGPL-3.0-or-later
