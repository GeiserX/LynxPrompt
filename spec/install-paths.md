# Install paths

[install-paths.json](install-paths.json) lists the only paths a client may write. Everything else is refused, whatever the server or the repository says. The list is per kind and per agent, once for a project and once for the home folder (`-g`).

How a client decides:

1. The path passes [paths.json](paths.json) and holds no junk segment.
2. It matches a pattern of a group whose kind is the kind of the item. An `instructions` item may also match a group for commands or for Codex agent files. Those files came from 4.x and keep their own place.
3. No folder on the way is a link, and the file itself is not a link.
4. The file does not exist, or this client tracks it and it is unchanged. Otherwise the client asks.

When step 1 or 2 fails, the item is for download only.

The client does not edit files that also hold other settings, such as `settings.json`, `config.toml` or `opencode.json`. That is why some agents have no `mcp` group.

## Adding a path

Open the vendor's current public documentation, add the pattern with the address of the page, and set `checked` to the date on which the whole list was read again. A path from memory, from a blog or from source code does not count. What could not be verified is in `notVerified`, with the reason.
