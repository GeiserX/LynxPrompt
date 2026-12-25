# From 4.x to 5

One rule comes first: nothing becomes visible to more people than before.

The import is one offline run from a frozen copy of 4.x into a new, empty database. It never changes the source. It never converts content.

| Data | Holds |
|---|---|
| [migration/tables.json](migration/tables.json) | The end of all 34 tables and of every column |
| [migration/types.json](migration/types.json) | What each of the 53 old types becomes, and its file name |
| [migration/rules.json](migration/rules.json) | Versions, visibility, collections, tokens, roles, sign-in, and the reasons to stop, with examples |
| [migration/example.json](migration/example.json) | One small made-up source and the exact result |

## The run

1. The operator stops all writers and makes the copy.
2. The job gets the source databases by name, one setting each, the target, and the cutover time. The cutover time stays the same when the import runs again. It reads what tables and enum values the source really has. Anything without a rule stops it with `unknown_schema`.
3. A source that the operator names as absent is absent. A source that is named and cannot be read stops the job. An empty or unreachable source is never a fresh install.
4. The target must be empty and must not be the source.
5. The job writes the private exports, then the new database.
6. It compares by owner, item, version, collection, path and exact bytes, by opening every sealed value. Equal totals are not enough.
7. It sets `Instance.readyAt` last. The app serves nothing without it and never starts an import by itself.

An interrupted run leaves `readyAt` empty. The operator throws the target away and starts again. A second run from the same copy, with the same data key and the same cutover time, gives the same ids, numbers, dates and plain bytes. Only nonces and `Instance.readyAt` differ.

The report holds counts per rule. It names rows by id only, and never holds content, names, addresses or digests.

## Items

- **Kind and file name** come from [types.json](migration/types.json). An item whose current text does not fit its kind becomes `instructions` with its file name, private.
- **The repository path** of 4.x is a whole file path. Its folder becomes `Item.repositoryPath` and its last segment the file name. A skill gets no `repositoryPath`, because its place comes from its name. When the path breaks a rule of [paths.json](paths.json), the item gets neither. The old path is then only in the owner export.
- **Commands** stay the file they were. Nothing turns them into skills.
- **Placeholders** such as `[[NAME|default]]` stay as text. Saved values go to the owner export.

## Versions

| Pointer | Stored | Current text | Result |
|---|---|---|---|
| 1 | none | A | 1 (added) |
| 3 | 1, 3 | differs from 3 | 1, 3, 4 (added) |
| 3 | 1, 3 | equals 3 | 1, 3 |
| 5 | 1, 3 | differs from 3 | 1, 3, 5 (added) |
| 5 | 1, 3 | equals 3 | 1, 3, and 3 is current |
| 2 | 1, 2, 3 | equals 3 | 1, 2, 3, and 3 is current |
| 2 | 1, 2, 3 | equals 2 | 1, 2, 3, 4 (added) |

The full rule and more cases are in [rules.json](migration/rules.json).

## Collections

Every account gets Personal. Every hierarchy becomes a private collection with its id. Public items of an account go to one public collection that is simply called `Public`. So a hierarchy with private and public items is split in two, and its name, description and root stay private.

An account may publish after the import only when at least one of its items stayed public.

## Tokens and sign-in

The token of a machine keeps working with a new client, because its hash is copied. Read stays read, write stays write, and the scope is all collections of the owner. Writes to a public collection are refused. A token that only covered the profile is revoked. So is a token that waits in a CLI login that nobody collected.

Sessions, mail links and passkeys end. The job stops when a person would lose the only way to sign in.

## Going back

Until writes open, the operator switches back to the frozen 4.x database and image. After that, faults are fixed forward. The frozen copy, its dumps and the exports are deleted after `limits.oldDataDays`.
