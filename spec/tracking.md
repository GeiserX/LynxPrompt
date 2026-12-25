# Tracking files

A tracking file tells a client which files on this machine came from which item. [tracking.json](tracking.json) has the fields of both formats and the cases.

## Version 4

`.lynxprompt/blueprints.yml`, YAML, `version: "1"` and a list `blueprints`. An entry is one file.

- `checksum` is a short digest of the cloud text after white space at the ends was cut and line ends were made equal. `localChecksum` is the same for the file as written, when that differs.
- `variables` holds the values that `pull --vars` wrote into the file.
- No entry holds a usable version number.
- A file that cannot be read counts as empty, and entries that point outside the project are skipped.
- `<file>.remote` marks a conflict that nobody has settled.

## Version 5

`.lynxprompt/items.json` in a project, `~/.lynxprompt/items.json` for `-g`. An entry is one item.

```json
{
  "format": 2,
  "server": "https://lynxprompt.example",
  "items": [
    { "id": "…", "kind": "skill", "version": 7,
      "targets": [".agents/skills/tidy-notes", ".claude/skills/tidy-notes"],
      "files": [{ "path": "SKILL.md", "size": 7, "sha256": "…", "executable": false }] }
  ]
}
```

- `version` is the base of the next push. A client never guesses it.
- `files` is the manifest of that version, so a client sees local changes without asking the server.
- `targets` name where the item lies. When a skill has two copies and they differ, pull and push refuse and name both.
- The file holds no token, no item name and no variable value.

The file comes with a repository, so a client does not trust it:

- `targets` must pass [install-paths.json](install-paths.json).
- `server` must be the server the client is set up for. Otherwise the client stops. It never sends a token to the address in this file.
- A file that cannot be parsed, or has another `format`, stops the client. It is never treated as empty and never overwritten.

`v5.states` in the data file says what `pull` and `push` do for every combination of local and server state.

## From 4 to 5

A 5.x client looks at `.lynxprompt/blueprints.yml` on `status`, `pull`, `push` and `diff`, and handles every entry whose file, or folder for a skill, is not yet in the `targets` of its item in `items.json`. The same item may stand at two places. It removes `bp_` or `usr_` from the id, reads the current version from the server, and makes a fresh comparison. The first line that fits decides:

| # | Found | Outcome |
|---|---|---|
| 1 | The path leaves the project or breaks a path rule | `ignored` |
| 2 | The id starts with `sys_` | `retired` |
| 3 | The server answers 404 for the item | `gone` |
| 4 | `install-paths.json` does not allow the path for the kind | `no_place` |
| 5 | `<file>.remote` exists | `settle` |
| 6 | The file is gone | `missing` |
| 7 | The item is already linked at another path | `place` when the link has one file and this file has the same bytes as that copy, else `choose` |
| 8 | Without variables: file and server text have the same old checksum. With variables: file and server are both as 4.x left them | `same` |
| 9 | The file is as 4.x left it | `pull` |
| 10 | Variables were filled in | `choose` |
| 11 | The server text still has the recorded checksum | `push` |
| 12 | Anything else | `choose` |

"As 4.x left it" means that the old checksum of the file equals `localChecksum`, or `checksum` when there is none.

For a skill the path is `<folder>/<name>/SKILL.md`, where `<name>` is the `name` that a YAML parser reads from the server's `SKILL.md`. The link names the folder, for a second place too. An old link knows only that one file. When the item has more files now, its text counts as changed on the server.

`place` adds the path, or the folder of a skill, to the link that exists. `same` and `push` make a link to the current version at once, because the comparison has just shown what it is. The link has `unconfirmed: true`. Before the first write from such a link, in either direction, the client shows the comparison and asks once. Then it removes the mark. Without a terminal it refuses. The other outcomes make no link until the person has chosen.

- When the bytes on disk differ only in line ends or white space at the ends, the entry keeps the digest of the file as `local`. So the file does not look changed.
- A link with filled-in variables has `filled: true`. The values are not copied, and push refuses such an item.
- The client never changes or deletes `blueprints.yml`. An entry without a link is named by `status` and nothing else happens to it.
