# lynxp

`lynxp` keeps the files that steer coding agents on a LynxPrompt server: skills, instructions such as `AGENTS.md`, agents and MCP configurations. It saves them there, installs them in other projects and on other machines, and shows what changed.

It needs Node 22 from 22.21 on, or Node 24.5 or newer. Without Node, download a ready-made program from a [release](https://github.com/GeiserX/LynxPrompt/releases). The package installs nothing else. It sends no usage data and calls no AI service.

```bash
npm install -g lynxprompt                     # macOS, Linux and Windows
brew install GeiserX/lynxprompt/lynxprompt    # macOS and Linux
choco install lynxprompt                      # Windows
sudo snap install lynxprompt                  # Linux. -g does not work, because a snap cannot read hidden folders in your home
```

`npx lynxprompt <command>` works without installing. `lynxprompt` and `lynxp` are the same program. The snap and the ready-made programs have only the name `lynxprompt`. To use the short name with the snap, run `sudo snap alias lynxprompt lynxp`. With a ready-made program, rename the file.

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
| `lynxp logout` | Revokes the login of this machine on the server, then forgets it here |
| `lynxp push [<place> ...]` | Saves changed files as a new version, or sends something new |
| `lynxp pull [<what> ...]` | Updates linked files, or installs something |
| `lynxp status` | Shows what differs between here and the server |
| `lynxp diff [<what> ...]` | Compares files here with the current version on the server |
| `lynxp check [<place> ...]` | Checks files here without the network |
| `lynxp mcp` | Serves your library to an agent over MCP |

`lynxp <command> --help` shows every option. `push`, `pull`, `status`, `diff` and `check` work in the project around the current folder. With `-g` they work with the agent files in your home folder.

### login

```bash
lynxp login --server https://lynxprompt.example    # your own server, also used by later commands
lynxp login --read-only --days 90
lynxp login --collection <id>                      # this machine may use one collection only
```

`lynxp` shows a code and opens the page where you confirm it. `--no-browser` only prints the address. The address has to start with `https://`. Plain `http://` works for this computer, and for a private network after you say yes once.

### push

```bash
lynxp push                                    # every linked item with changes
lynxp push AGENTS.md -m "Shorter"             # one item, with a note for the version
lynxp push .agents/skills/tidy --collection Work
```

A new item is private and goes to your Personal collection, unless you name another one. A place has to be one that an agent reads, such as `AGENTS.md`, `.claude/skills/<name>`, `.cursor/rules/<name>.mdc` or `.mcp.json`.

- If someone saved a newer version in the meantime, nothing is sent. Compare with `lynxp diff`. Then `lynxp pull <item> --keep` takes everything from that version that you did not change, and the next push saves your changes on top of it. `--replace` takes the server's files.
- `lynxp` names every file that it sends for the first time.
- `lynxp` asks before a push deletes files. It also asks before it sends text that looks like a password or key, or a file whose name usually means one, such as `.env` or `id_ed25519`. It also asks if the item was moved to another collection, or if the collection already has an item with that name. `--yes` answers yes.
- If an item is installed in several places, a push also updates the other copies, and `lynxp` names every file that it writes there. It asks before it replaces or deletes your files there, or changes whether one can be executed. A file that you changed in another copy is never deleted.
- If the server is too busy for an upload, `lynxp` waits as long as the server says, 90 seconds at most.
- If the answer to a new version gets lost on the way, `lynxp` checks whether the version was saved. If it cannot find out, it says so. Then run the same command again. It checks first and saves nothing twice.
- If the answer to a new item gets lost, look in your library before you push again, because a second push makes a second item. If the item is there, link it with the command that `lynxp` prints.
- You cannot push to a public collection. Save there on the website, where you see what everyone will be able to read.

### pull

```bash
lynxp pull                                    # everything that is linked here
lynxp pull tidy-notes                         # one of your items, by its name or id
lynxp pull Work                               # a whole collection
lynxp pull https://lynxprompt.example/c/<collection>/<item>   # the address of its page
lynxp pull 'https://lynxprompt.example/share#lpr_…'   # a read link, in quotes and as the first argument
lynxp pull tidy --for claude-code             # in the place that this agent reads
lynxp pull tidy --to .claude/skills/tidy --to .agents/skills/tidy
```

- A skill goes to `.agents/skills/<name>`, and also to `.claude/skills/<name>` if you use Claude Code. Your own files of another kind go back to the folder that they came from. For any other place, use `--for` or `--to`. With `-g`, everything but a skill needs one of the two.
- If the address of a page has a `?`, leave it out with all that follows. An address chooses the server for this one command only. `lynxp` sends the login that it has for that server, or none. A private item needs `lynxp login --server <address>` first. Each command and each folder works with one server. To update what you installed from an address, run the same command again. That works without a login.
- Files that you changed are never replaced unless you say so. `--replace` takes the server's files. Without a name it skips items where only you changed something. To undo your changes, name the item: `lynxp pull tidy-notes --replace`.
- `--keep` keeps every file that you changed, added or deleted here. The others it takes from the server. `lynxp` names the files that it left, and those that were also changed on the server. The next push replaces the server's text of these, so look at them first with `lynxp diff`. A file or folder can have two spellings that differ only in capitals. Then `--keep` changes nothing and says how to go on.
- A file that you changed is never deleted. If the new version no longer has it, `lynxp` stops and names it.
- If the server has an older version than your link, `lynxp` stops too. Continue with `--replace`, or with `--keep`. Here `--keep` takes nothing from the server, because your files may be newer.
- If a skill was renamed on the server, `lynxp` asks before it moves the link to the new folder. The old folder stays as it is. To choose the place yourself, use `--to`.
- Someone else's files can run on your machine. `lynxp` lists them and asks before it writes the first one, and again for every new version. Without a login, every item counts as someone else's. In a script, name the exact version: `lynxp pull <id>@<version> --allow-commands`.
- `[[NAME]]` in a text is filled in with `--vars NAME=value`. The values stay on this machine. `.lynxprompt/items.json` lists the places that may hold them, never the values, and nothing from there is pushed. To remove the values, run `lynxp pull <item> --replace` without `--vars`. It replaces every copy with the server's files. To send such a file on purpose, copy it to another place.
- `pull` writes everything or nothing. If the disk stops it in the middle, it names the files that are done, and each of them is whole.
- `--yes` deletes files that the new version no longer has, and moves the link of a renamed skill. `lynxp` still names them first. `--yes` says yes to nothing else.
- Two commands never write in one folder at the same time. The second one waits a moment and then stops with the code `busy`. It names the lock file. If no other command is running, delete that file. This can happen after a restart of another computer that uses the same folder.

### status, diff and check

`status` changes nothing. `diff` shows the server with `-` and your files with `+`. `check` finds files that an agent or the server would refuse, and hidden characters, which an agent reads and a person does not see. It also names scripts, and text that looks like a password or key, but these do not make it fail. It needs no login and no network, so you can use it in a CI job. Without a place it checks everything that is linked, the folders of the agents, and files such as `AGENTS.md` in every folder without a dot. To check a file in another folder with a dot, name it.

### mcp

`lynxp mcp` is an MCP server on standard input and output. It offers `search` and `get_item`. With `--write` it also offers `save_item`, which can create private items and new versions, and refuses text and file names that look like a password or key. Each item comes with its `address`. `lynxp pull <address>` installs it from the same server, whatever server your terminal uses.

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

Without a terminal, the answer to every question is no. The message then shows the full command that says yes.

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
| `LYNXPROMPT_TOKEN` | A token to use instead of the saved login. It needs `LYNXPROMPT_API_URL`, so it never goes to another server |
| `LYNXPROMPT_API_URL` | The server of this command, for example `https://lynxprompt.example` |
| `LYNXPROMPT_CONFIG_DIR` | The folder for the login and your answers |
| `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` | The proxy |
| `NO_COLOR` | No colours |

```yaml
# A CI job that fails when the files of the agents are broken
- run: npx -y lynxprompt@5 check
```

## What it keeps on your machine

The login and your answers are stored in `~/.config/lynxprompt`, or in `%APPDATA%\lynxprompt` on Windows, and only you can read them. An answer counts for one server, one item and one place. Pulling and pushing count separately. So a link that comes with a repository does nothing until you say yes to it on your machine.

`lynxp` writes only below the project, or below the folders of your agents with `-g`, and only at [places that an agent reads](https://github.com/GeiserX/LynxPrompt/blob/main/spec/install-paths.md). It never writes through a symbolic link.

## From 4.x

- `lynxp` uses the login of 4.x until you run `lynxp login`. `lynxp logout` ends it on the server too.
- Links in `.lynxprompt/blueprints.yml` move to `.lynxprompt/items.json` with the next `pull` or `push`. `lynxp` compares each file with the server first and asks once. It never changes the old file.
- The commands `wizard`, `init`, `analyze`, `convert`, `merge`, `import`, `search`, `list`, `hierarchies`, `link`, `unlink`, `sync`, `whoami` and `config` are gone. Each of them prints one line that says what to use now.

## Use it from a program

The package also holds the client itself, as `lynxprompt/client`. [Its page](https://github.com/GeiserX/LynxPrompt/blob/main/packages/client/README.md) has an example.

## Licence

AGPL-3.0-or-later
