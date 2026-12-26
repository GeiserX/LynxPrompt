# From 4.x to 5

One rule comes first: nothing becomes visible to more people than before.

The import is one offline run from a frozen copy of the last 4.x release into a new, empty database. It never changes the source. It never converts content.

| Data | Holds |
|---|---|
| [migration/tables.json](migration/tables.json) | The end of all 34 tables and of every column, and the form of the exports |
| [migration/types.json](migration/types.json) | What each of the 53 old types becomes, and its file name |
| [migration/rules.json](migration/rules.json) | Source checks, versions, visibility, collections, tokens, roles, sign-in, the counts of the report and the reasons to stop, with examples |
| [migration/example.json](migration/example.json) | A small made-up source and the columns that the rules decide |

## The run

1. The operator stops all writers and makes the copy, together with the uploads folder and the sign-in configuration of 4.x.
2. The job gets one setting per source store, the target, the cutover time and the number of lost sign-ins that the operator accepts. It takes the lock, then checks the sources and the target by `source` in rules.json.
3. It works out the whole result and stops for any reason in `stops` before it writes a row.
4. It writes the private exports into a new folder outside the uploads folders, then the new database.
5. It reads both back and compares them with what the rules give. `Instance.readyAt` comes last. The app serves nothing without it and never starts an import by itself.

The report holds counts, listed under `report` in rules.json. It names rows by id only, in a list that stays with the operator. It never holds content, names, addresses or digests.

## The comparison

It compares records by their keys:

- Every row with its owner, collection, kind, version number and dates
- Every file with its path, size, mode and exact bytes, and every note
- Every sealed value after opening it
- Every export record and every uploaded file

The expected side comes from the frozen copy, which is read a second time for this. It shares no code with the part that wrote, apart from file rules, hashes and the zip reader that have tests of their own.

A missing, extra, repeated or misplaced record is `comparison_failed`. Equal totals are not enough. Zip bytes, nonces, sealed bytes and `Instance.readyAt` are never compared, because they differ in every run.

## Run it again

An interrupted run leaves `readyAt` empty. The operator checks that first, because a run can also break off after it has set the date and before it has printed its report: such a target is complete and stays. Without a date the operator deletes the target and starts again. The export folder of that run goes too: it can be incomplete, and it holds private data. The next run takes a new one, and stops with `export_folder` when the folder exists already. A second run gives the same records when it has the same copy, data key, cutover time and sign-in configuration. So none of the four changes between a rehearsal and its repetition. With another data key it is a different run, with other ids for the rows that 4.x did not have. A later `rewrap` changes no id and no date.

Expiry is judged at the cutover time in the report, and at the real time by the server.

`Instance.startedAs` is `import`, and `signupOpen` takes the setting of the frozen 4.x.

## Items

- **Kind and file name** come from [types.json](migration/types.json). They are decided from the old path and the current text, before a name is made up.
- **What does not fit** becomes private `instructions` for download only. Its file name is one that no pattern of [install-paths.json](install-paths.json) takes, so a client cannot install it by accident. No extra field marks it.
- **What no client may write** where 4.x had it keeps its kind and its place, and is for download only. `place_not_allowed` in the report counts these items, and `place_shared` those that have one place with another item of their collection. The ids are in the list of the operator.
- **The repository path** of 4.x is a whole file path. Its folder becomes `Item.repositoryPath` and its last segment the file name. A skill gets no `repositoryPath`, because its place comes from its name. The old path is always in the owner export.
- **Commands** stay the file they were. Nothing turns them into skills.
- **Placeholders** such as `[[NAME|default]]` stay as text. Saved values go to the owner export.

## Visibility

Version 5 shows the file name of a public item, and 4.x hid some of them. So an item stays public only when its file name was already public. The rule and its cases are under `visibility.fileName` in rules.json. `work/Acquisition-Orchid.md` becomes private. `work/AGENTS.md` stays public, and its folder is shown to the owner only.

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

Every account gets Personal. Every hierarchy becomes a private collection with its id and name. Public items of an account go to one public collection that is simply called `Public`. So a hierarchy with private and public items is split in two, and its name, description and root stay private.

An account may publish after the import only when at least one of its items stayed public.

## Tokens and sign-in

The token of a machine keeps working with a new client, because its hash is copied. Read stays read, write stays write, and the scope is all collections of the owner. Writes to a public collection are refused. A token that only covered the profile is revoked. So is a token whose CLI login row still holds it, because nothing proves that anyone received it.

Sessions, email links and passkeys end. Addresses are kept in lower case. When two accounts then have the same one, both lose it, and `signIn.addresses` in rules.json has the cases. The job stops when accounts would lose their only way to sign in, until the operator accepts the exact number.

## The complete fixture

`example.json` is a projection. The importer adds an executable fixture with real 4.x tables, and compares all of the following:

- Every kept column of every kind of row, one linked `Account` among them, and the counts of the report
- Two versions with the same date and different variables, a JSON null beside an SQL NULL, and a number that a floating point value cannot hold
- Notes, file size, mode, canonical manifest, stored bytes that count towards the limits, and both dates of every row
- Owner exports for two accounts, the operator export, and uploaded files, used and unused
- `Instance` with `startedAs`, `signupOpen` and the report

It also has cases that must fail:

- Two owners, two notes or two variables swapped
- A missing `Account`, or an extra row
- A target that is a source under another address
- A wrong data key

One case interrupts a run and starts again with an empty target, and must succeed. A second run after the first user has saved must refuse the target.

## Going back

The import never changes the 4.x installation, so the operator can always switch back to its frozen databases and image. What was saved in version 5 since then is not in 4.x. So once people save in version 5, fix faults there and do not go back. The frozen copy, its dumps and the exports are deleted after `limits.oldDataDays`.
