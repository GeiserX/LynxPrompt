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
      "collectionId": "…", "updatedAt": "2026-01-05T10:00:00.000Z",
      "targets": [".agents/skills/tidy-notes", ".claude/skills/tidy-notes"],
      "files": [{ "path": "SKILL.md", "size": 59, "sha256": "…", "executable": false }] }
  ]
}
```

- `version` is the base of the next push. A client never guesses it.
- `files` is the manifest of that version, so a client sees local changes without asking the server.
- `collectionId` is sent as `baseCollectionId` with a push. When the item was moved, the server refuses the push. The client then reads the item, shows where it is now, and asks before it records the new collection.
- `updatedAt` only tells the client to read the item again. A rename never makes a push conflict.
- `targets` name where the item lies, from the project folder. With `-g` they start with `~/` or `%APPDATA%/`, as in [install-paths.json](install-paths.json). A client never moves files by itself. When the place that the server names has changed, or a skill has another `name`, the client says so and the person links the item again. A target that no longer fits the `name` of the skill leaves the link then, after a question. Its files stay where they are.
- `filled` lists the places that may hold values which were filled in, in the form of `targets`. A place can stay in the list when it is no target any more. Only a pull that takes the values back removes it. See [client.md](client.md#values-that-were-filled-in).
- The file holds no token, no item name and no variable value.

The file comes with a repository, so a client does not trust it:

- An entry needs the approval of this machine, for pull and for push. See [client.md](client.md#approval-of-a-link).
- Kind, and the name of a skill, come from the server and not from this file.
- `targets` must pass [install-paths.json](install-paths.json).
- `server` must be the server the client is set up for. Otherwise the client stops. It never sends a token to the address in this file.
- A file that cannot be parsed, or has another `format`, stops the client. It is never treated as empty and never overwritten.

`v5.states` in the data file says what `pull` and `push` do for every combination of local and server state. An item that is missing from a list is read by its id before the client calls it gone. When the server has a lower version than the link, pull and push refuse. The person then keeps the files here on top of that version, or takes the server's files.

When only one copy of an item is not as the link says, that copy is the changed one. A push sends it and brings the other copies up to date. A pull leaves it as it is, and writes its files again when all of them are gone.

That copy can also be an old one. Git can bring a new version of the link and of one copy, while another copy is not in git and keeps the text from before. So a client notes for each copy the version that its files come from, next to the approvals in the settings folder. It does so when a pull or push finds or leaves the files of the linked version there and no other ones. A copy with changes keeps its note when a pull or push brings it to the next version, also with `--keep`. A copy without a note gets none from `--keep`, because the files that it keeps can be old. A push without a target sends the one changed copy only when this note has the version of the link. Else it refuses. It says that the copy may be out of date or have changes of the person, and names the commands that compare it, bring it up to date and send it. The first of them comes before the one that replaces files. It also names the files there that the version does not have, because a pull never removes them. A pull says the same when a file differs or is gone, also when the server has a newer version.

When more copies differ, pull and push refuse and name every copy. A push also refuses when all files of a copy are gone. The way out is to name one target in the command. `withTarget` in the same rows says what happens then. A push that ended before every copy was written is no such case: when one copy is what the newer version on the server has, and no other one has something of its own, the same push writes the rest.

A pull removes a file only when the new version no longer has it, the link tracks it, it is unchanged, and the person agrees. A changed file that the new version no longer has is a conflict, and no option of a command removes it. Files that the link does not track stay. `v5.updates` has the cases.

- A name that changes only in capitals is one rename and no removal. This holds on every disk, for pull and for push, and for the name of a folder too. If the rename stopped in the middle, the next pull still knows the file and finishes it.
- A file may become a folder, and a folder a file. Then the old files go first, under the rules above. Any other file in the way stops the pull.
- A push that brings the other copies up to date follows the same rules as a pull. A person sees every file that is written there. One that the link does not cover, one that gets another execute bit and one that is removed need a yes. Each copy needs the approval of this machine. The client names the files that stay in another copy and are not in the new version.
- Two commands never write in one folder at the same time. From the last check to the last file, a client holds a lock in `.lynxprompt`: a file `.lock-<machine>-<process>-<random>`. It creates this file first, and then looks for the files of others. On Linux, `<machine>` also stands for the process namespace, because two containers can have one name and count their processes apart. When Linux does not tell the namespace, a client clears no lock. Only the lock of a process that has ended on the same computer counts for nothing. Its age never matters. A client that cannot go on names the file and when it was made, so that the person can delete it. No client holds a lock while it waits for a person or for the server.

The tracking file is written last, after all files are in place.

### Keep both sides

A person can keep the files here and go on from the version of the server. The client then compares every file of every target with the link, and moves the link to that version last:

| Here | On the server | The client |
|---|---|---|
| unchanged | changed | writes the server's file |
| absent, and not in the link | added | writes the server's file |
| unchanged | removed | removes the file |
| changed, added or deleted | unchanged, or not there | leaves the file as it is here |
| changed, added or deleted | changed, added or removed in another way | leaves it as it is here, and names it: the next push replaces the server's text |

So the next push undoes no change of someone else in a file that the person did not touch. Also:

- The writes follow every rule of a pull, with its questions. After a no, the link stays too.
- When the server has a lower version than the link, the client writes and removes nothing. The files here can be the only copy of what the server lost. It names every file that differs.
- A target without any of its files gets none. When this is so for all targets, there is nothing to keep, and the client stops.
- A place that may hold filled-in values is refused, as for a push.
- When a file or a folder has two spellings that differ only in capitals, the client refuses before it asks or writes, and names every spelling. It compares the link, the version of the server and the names of the entries on the disk. So the answer is the same on every disk. `v5.spellings` has the cases.
- A link of version 4 can be kept when it is the only copy of its item here. With a second copy, or together with another place, the client refuses. When its file is gone, there is nothing to keep, whatever else is in the folder.

## From 4 to 5

A 5.x client looks at `.lynxprompt/blueprints.yml` on `status`, `pull`, `push` and `diff`, and handles every entry whose file, or folder for a skill, is not yet in the `targets` of its item in `items.json`. The same item may stand at two places. Copies of one item that get a link in the same run share one entry, and each copy keeps its own comparison. It removes `bp_` or `usr_` from the id, reads the current version from the server, and makes a fresh comparison. The first line that fits decides:

| # | Found | Outcome |
|---|---|---|
| 1 | The path leaves the project or breaks a path rule | `ignored` |
| 2 | The id starts with `sys_` | `retired` |
| 3 | The server answers 404 for the item | `gone` |
| 4 | `install-paths.json` does not allow the path for the kind | `no_place` |
| 5 | `<file>.remote` exists | `settle` |
| 6 | The file is gone | `missing` |
| 7 | The item is already linked at another path | `place` when the link has one file, its first copy is unchanged, neither side has variables, and this file has the same bytes. Else `choose` |
| 8 | Without variables: file and server text have the same old checksum. With variables: file and server are both as 4.x left them | `same` |
| 9 | The file is as 4.x left it | `pull` |
| 10 | Variables were filled in | `choose` |
| 11 | The server text still has the recorded checksum | `push` |
| 12 | Anything else | `choose` |

"As 4.x left it" means that the old checksum of the file equals `localChecksum`, or `checksum` when there is none.

For a skill the path is `<folder>/<name>/SKILL.md`, where `<name>` is the `name` that a YAML parser reads from the server's `SKILL.md`. The link names the folder, for a second place too. An old link knows only that one file. When the item has more files now, its text counts as changed on the server.

A `blueprints.yml` that cannot be read stops the move, and neither file is changed.

`place` adds the path, or the folder of a skill, to the link that exists, and marks the link `unconfirmed` again. `same` and `push` make a link to the current version at once, because the comparison has just shown what it is. The link has `unconfirmed: true`. Before the first write from such a link, in either direction, the client shows the comparison and asks once. Then it removes the mark. Without a terminal it refuses. The other outcomes make no link until the person has chosen.

- When the bytes on disk differ only in line ends or white space at the ends, the entry keeps the digest of the file as `local`. So the file does not look changed.
- 4.x did not record the execute bit. It comes from the manifest of the server. A file that has another one here, and the text that 4.x left, counts as unchanged.
- A link with filled-in variables has its target in `filled`. The values are not copied, and push refuses such an item. A file with variables that has no link yet counts as filled in too.
- The client never changes or deletes `blueprints.yml`. An entry without a link is named by `status` and nothing else happens to it.
