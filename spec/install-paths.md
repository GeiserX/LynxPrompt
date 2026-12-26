# Install paths

[install-paths.json](install-paths.json) lists the only paths a client may write. Everything else is refused, whatever the server or the repository says. The list is per kind and per agent, once for a project and once for the home folder (`-g`).

How a client decides:

1. The path passes [paths.json](paths.json) and holds no junk segment.
2. It matches a pattern of a group whose kind is the kind of the item. An `instructions` item may also match a group for commands or for Codex agent files. Those files came from 4.x and keep their own place.
3. No two items of the command share a place. The cases are under `plans`.

A file such as `AGENTS.md` or `CLAUDE.md` may stand in any folder, also below one that starts with a dot. `ownFile` names the folders where it may not, because a tool there reads every file as an agent, a command, a skill or a hook. A tool folder that is not at the root of the project, such as `packages/api/.claude/rules`, counts only for the agents whose documentation says so. Their patterns start with `**/`. Everything else below the root stays for download only.

When step 1 or 2 fails, the item is for download only. When step 3 fails, nothing is written and the client names the items. This happens easily with a whole collection, because many items can be called `AGENTS.md`.

`defaults` says where an item goes when the person names no path. The place of an item is unknown when its `repositoryPath` is null, for example after an import. The client then proposes one and asks. An empty `repositoryPath` is the root of the project and needs no question.

[client.md](client.md) has the rest: links, consent and how a file is replaced.

The client does not edit files that also hold other settings, such as `settings.json`, `config.toml` or `opencode.json`. That is why some agents have no `mcp` group.

## Adding a path

Open the vendor's current public documentation, add the pattern with the address of the page, and set `checked` to the date on which the whole list was read again. A path from memory, from a blog or from source code does not count. Put `**/` in front of a tool folder only when the page says that the agent also reads it below the root. What could not be verified is in `notVerified`, with the reason.
