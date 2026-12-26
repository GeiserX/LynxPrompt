# Decisions

What the design left open, and the simplest safe choice. One line each: choice, then reason.

## API

- Files go up as `multipart/form-data` with `meta` and `archive`: browsers and Node both build it without extra code.
- A save is an edit of the base version, not a full copy: then a missing file can never mean a deletion.
- One common top folder is removed only when an item is created: in an edit it would silently move `scripts/run.sh` to `run.sh`.
- Metadata changes name `baseUpdatedAt`, file changes `baseVersion`: a rename adds no version, so the version number cannot protect it.
- File changes, moves and deletes also name `baseCollectionId`, and not `baseUpdatedAt`: a move changes who can read the item, and a rename must not stop a push.
- A move does not change `updatedAt` of the two collections: publishing already compares the exact list of items.
- `mine` is the one field that clients and pages need to tell own things from other people's: an account id would say more.
- A review lists files without digests: the same list is part of an error.
- The server refuses system and git files instead of leaving them out: only a client can show the list to a person first.
- A denied write by a read token is 404 like every other denial: one rule without exceptions leaks nothing. `GET /me` tells a client its role.
- 401 only when a sent credential is not live, or when none was sent to an operation that needs one: neither says anything about a row.
- A collection must be empty before it is deleted: that way every item that goes is deleted or moved by name.
- A write token cannot delete an item or create a collection: deleting ends history that a token may not even see, and no client command needs either.
- A write token can change name, description and repository path of an item in a private collection: `push` must be able to follow a rename in the files.
- A read link cannot cover Personal: imported private items land there, and one wrong click would share them all.
- Tokens see the account name and not the email address: a copied token should tell little.
- Public answers name no account: the design has no profiles, and less is shown than before.
- The version list says that a note exists and does not show it: lists read readable columns only.
- When an admin stops publishing, public collections are hidden at once and come back when it is allowed again: stopping must also work on what is public already.
- Until then writes still treat them as public: otherwise a token could add files that nobody reviewed, and they would appear later.
- A new name or description of something public needs no review: the design asks for one when public files change.
- The CLI login page is `/signin?cli=<loginId>`: it needs no page beyond the 14, and the code stays out of the address. The client builds the address itself, so no answer can send it elsewhere.
- "Sign out everywhere" ends approved logins that nobody collected: their token has not reached a machine yet.
- The first admin comes from `SUPERADMIN_EMAIL` at start, or from an offline command: no request can make one.
- Admin pages ask for no second sign-in: an admin cannot read private rows.
- CLI codes use 32 letters and digits without 0, 1, I and O: they are typed by hand.
- Read links start with `lpr_`, tokens with `lp_` as before: a client can tell them apart before it sends one.
- Compare has no operation: the browser has both zips, and the server need not open two archives.
- Agreement to terms has no operation: it is stored at sign-in, on instances that set terms up.
- Archives and answers carry no `ETag`: it would be a digest in a readable place.
- The lock order is instance, then account, for every change of counted bytes: one order cannot deadlock, and two accounts cannot share the last room.
- `not_found` and `invalid_request` can come from every operation: a token that asks for something it may not have needs an answer everywhere.

## Files

- Byte limits are decimal, and 4 KB is 4,096 bytes: "at least 4 KB" is true for both readings.
- One path segment has at most 255 bytes: common file systems cannot write more.
- `< > : " | ? *`, and a dot or space at the end of a segment, are refused: Windows cannot write them or changes them.
- Hidden characters in paths are refused: nobody can type or compare such a name.
- Paths must be in NFC and clients convert before they send: one stored form keeps manifests comparable.
- Folders that differ only by case are refused like files: they become one folder on macOS and Windows.
- A header size that is wrong is refused even below the limits: an honest tool does not write one.
- Sizes behind the data (a data descriptor) are accepted: macOS and every tool that writes into a pipe use them.
- Bytes that belong to no entry are refused: another reader could find a file in them.
- `path` in a limit error names the file in which unpacking stopped: the server does not read on to find out which file is the largest.
- A folder entry is not kept: a version has files only.
- The rule for kinds is checked on new and restored versions, not on imported ones: import changes nothing.
- An `mcp` file has `mcpServers` and no other top-level key: anything else is a settings file with more in it.

## Numbers that the design does not give

- 10 GB for the whole instance by default, set with `INSTANCE_STORAGE_BYTES`: room for 100 full accounts on a small server.
- 100 live tokens and read links per account: more than anyone uses, and rows stay bounded.
- 1,200 requests per minute for an account: a first `pull` of 500 items needs two requests per item, and may be repeated at once.
- 20 sign-in steps and 10 CLI logins per minute for a network address, 3 email links per email address: enough for a person, and nobody can fill an inbox or a table.
- Pages of 50 rows, 100 at most, search text of 200 characters, CLI polls every 2 seconds.

## Sealing

- The key id is computed from the key: nobody has to number keys, and a wrong key is noticed at once.
- Keys are 64 hex characters: 4.x already asks for this form for its SSO key.
- The two test keys stop the start: they are public.
- `rewrap` moves the test value last, and only when no old value is left: until then the server needs the old key to start.
- CLI codes have a keyed hash: 40 bits are too few for a plain one.

## Import

- The last 4.x release is the only source, known by its exact list of migrations: one tested path is better than many. An older instance upgrades to that release first.
- A public item becomes private when version 5 would show a file name that 4.x hid: an old name can hold a person or a project.
- What cannot be installed safely gets a file name that no install pattern takes: that needs no extra field.
- An account with a linked provider can sign in when that provider is set up, whatever the state of its email address: it is matched by provider id. Only a new account, or a match by email, needs a verified address.
- Two accounts whose addresses differ only in capitals both lose the address: giving it to one of them could hand over an account.
- Lost sign-ins stop the job until the operator accepts the exact number: a wrong setting must not pass unseen.
- An added version takes the latest of all dates of its item: a row with an older number can have a newer date.
- `Public` takes the cutover time for its dates: everyone can read them, and the date of the account is private.
- A version number above 2,000,000,000 stops the job: the column stays a plain integer with room for new saves.
- Only numbers that 4.x still has as rows are reserved: a pointer without a row has no content to protect, and the owner export keeps it.
- A hierarchy whose name is its repository root keeps the name, and the report counts it: the page that makes a read link shows the name.
- The start-up test value, the success record and the sign-up switch live in a tenth table, `Instance`, with one row: the nine tables have no place for them.
- New ids come from an HMAC with the data key: random for others, the same in a second run.
- SUPERADMIN becomes admin, and ADMIN becomes a normal user: the 4.x ADMIN never saw the user list.
- All public items of an account go to one collection called `Public`: grouping by hierarchy would show which items belong together.
- Settings files, repository files and CUSTOM items become private, also when they were public: the design keeps private what does not fit a kind.
- Commands may stay public: agents still read them from a known folder.
- When the pointer is above all stored numbers and the text differs, the added version takes the pointer as its number: that is the number 4.x showed.
- When the pointer is above all stored numbers and the text is the same, nothing is added: the design adds a version only for a different text.
- Limits never stop or cut an import: bytes stay, and the report counts what is above a limit.
- Items of a team go to their author, private: the team ends.
- An item in another account's hierarchy goes to Personal of its own owner: its reach must not grow.
- A skill keeps no repository path: its folder comes from its name, and the old path is in the owner export.
- The operator gives the cutover time to the job: a second run then writes the same dates.
- Variables are not part of the version comparison: version 5 has no variables, and the owner export keeps them.
- A token in a CLI login that nobody collected is revoked: nobody can use it any more.
- The owner of an account with no way to sign in before the import does not stop it: nothing is lost.

## Clients

- `-g` never writes MCP files: the design names skills, agents and instructions only.
- Consent depends on whose item it is, its kind and its place, never on what a parser finds: a reader of contents can miss something.
- Commands and agent files need consent also when their kind is `instructions`: programs run what lies in those folders.
- Approval of a link and consent to a version are kept per machine: a repository must not approve itself.
- Two items of one command never share a place, and nothing is written then: 4.x let the last one win.
- Claude Code counts as present by its files only, not by a program on the `PATH`: a file check gives the same answer in every client.
- Clients write whole files only: merging into a shared settings file can lose what a person wrote.
- Environment variables that move an agent's home folder are not followed: a fixed list can be checked.
- The tracking file keeps file digests: it lies next to the files themselves. A project that ignores the files in git should ignore `.lynxprompt/` too.
- A broken tracking file stops the client: 4.x treats it as empty and then loses the links.
- The old tracking file is never changed: going back to a 4.x client stays possible until the cutover is final.
