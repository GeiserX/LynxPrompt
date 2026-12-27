# API v2

[openapi.yaml](openapi.yaml) lists every operation with its request, answers and error codes. This page holds the rules that belong to more than one operation. OpenAPI 3.1 was chosen because the clients can take their types from it.

The base is `/api/v2`. Bodies are JSON in UTF-8, apart from files. Unknown fields and query keys are refused with `invalid_request`. There are no CORS headers. Sign-in itself stays with Auth.js under `/api/auth/` and is not part of this contract.

Every answer has `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. None has an `ETag`, because a tag made from content would confirm a guess of it. Zip downloads also have `Content-Disposition: attachment` and `Content-Security-Policy: default-src 'none'; sandbox`.

## Who is asking

| Credential | Sent as | Actor |
|---|---|---|
| Browser session | Session cookie | The account |
| Write token, read token | `Authorization: Bearer lp_<64 hex>` | One machine of the account |
| Read link | `Authorization: Bearer lpr_<64 hex>` | A person without an account |
| None | | The public |

- A request with an `Authorization` header is judged by that header alone. When it is not live, the answer is 401 `invalid_credential`. It never falls back to the cookie or to public access. A session cookie that is not live gives the same answer, which also clears the cookie. So the next request of that browser is one without a credential.
- A token is 32 random bytes. The server keeps the SHA-256 of the whole string. Tokens of 4.x keep working, because their stored hash is copied.
- A read link is the address `/share#lpr_…`. Browsers do not send the part after `#`. The page reads it and sends it in the header. It must not store it or put it in another address.
- Every write with a session needs an `Origin` header that equals the configured origin exactly. A missing one is refused with 403 `origin_refused`. Requests with a token do not need it. `POST /cli/logins` and its `/token` accept a request without the header, and refuse another origin.
- A request may name in `X-For-Account` the id of the account that it is meant for. When the credential belongs to another account, the answer is 409 `other_account`. Without a credential it is 401 `invalid_credential`, even where the public may ask, because that account is no longer signed in. A page that was opened without an account says `nobody`, and then every credential gets `other_account`.
- A plain link sends no header, so `GET /me/export` and `GET /items/{itemId}/archive` also take the same in the query, as `forAccount`. Header and query are both compared.
- A session has to name its account in every write and for these two downloads. Without it the answer is 422 `invalid_request`. The website names it in every request of a session. A browser has one session for all its tabs, so an open page can outlive the account that it was made for. Without the check, a text of one person could go into the library of the next one, and a download could hold that library. A client with a token does not need it.
- At start, the server gives the admin role to the account whose verified address is `SUPERADMIN_EMAIL`, if there is one. No sign-in and no request does that, and nobody loses the role by it. The operator also has an offline command that gives the role by user id.

## Who may do what

[access.json](access.json) has a cell for every actor and every action. An operation names its actions in `x-access`.

- No access answers 404 `not_found` with the same bytes as for an id that does not exist. That is also the answer when a read token tries to write. A client that wants to explain this asks `GET /me` first, which tells role and scope.
- For readers, a collection is public while it is marked public and its owner can publish. For every write, the mark alone counts. `suspended` in the same file has the cases.
- An operation that never takes anonymous requests answers 401 `sign_in_required` when there is no credential, before it reads any row.
- `repositoryPath`, `repositoryRoot`, `email` and storage in use are left out of an answer when the actor may not see them. They are not null then.
- No token and no read link reaches an old version.

Checks run in this order: credential, `X-For-Account` and `forAccount`, `Origin`, shape of the request, access, `publishing_off`, all the rest.

## Errors

```json
{ "error": "limit_exceeded", "message": "docs/big.bin: The files are larger than 5 MB in total.", "details": { "limit": "unpackedBytesPerVersion", "max": 5000000, "actual": 5100000, "path": "docs/big.bin" } }
```

Clients branch on `error`. `message` says in words what is wrong, which rule or limit it breaks, and names the first few of a long list. It can change at any time. The codes, their status, and the keys and shapes of `details` are in [errors.json](errors.json). `onEveryOperation` lists the codes that any operation can give, and `x-errors` lists the rest. A list in `details` names every problem of that code. For `invalid_request` that is every problem of the first part that is wrong: the ids in the address, then the query, then the body. When unpacking stops at a limit, `actual` is the count at that moment and `path` is the file it stopped in.

A path in an answer or a message can hold any character that a zip can hold. Clients show control and hidden characters in a visible form.

## Pages

Lists take `limit` and `cursor`, and answer `{ "data": [...], "nextCursor": "..." }`. `nextCursor` is null on the last page. A cursor is opaque and only valid with the same filters. Rows that change while a client pages may appear twice or not at all. Rows that are equal in the named order follow by id, smallest first.

Lists hold readable columns only. The file list and the repository path are in the answer for one item, the file list and the note in the answer for one version. An empty note is a note, and null means that there is none. For `status`, a client compares `version` and `updatedAt` in the item list with its tracking file. It opens an item only when one of them differs. `mine` says whether the item or collection belongs to the account that asks. It is false without an account and for a read link.

## Files and zips

Files travel as a zip, never inside JSON. An upload is `multipart/form-data` with the part `meta` (JSON) and the part `archive` (zip). A download is a zip with the files at its root.

- [archive.json](archive.json) says how a zip is read and in which order the checks run.
- [paths.json](paths.json) holds the path rules. They are checked on all files that result from the change.
- [kinds.json](kinds.json) says which files each kind holds.
- The server keeps files as they are. It never changes line ends, never fills in `[[NAME|default]]`, and never drops a file. System and git files are refused with `junk_files`. The client shows that list and sends the zip again without them.
- A client checks a download against the limits, the path rules and the manifest before it writes the first file.

`repositoryPath` is the folder of a single-file item in its repository. It is empty for the root, or it passes the path rules and has no junk segment. A skill has none, and a request that sends one for a skill is refused, also with null. `repositoryRoot` is free text that helps the person recognise the repository. No client uses it as a path.

The kind of an item never changes. "Convert to a skill" creates a new item.

## Saving

These changes name what they are based on. The other ones have no base.

| Change | Names | When it is outdated |
|---|---|---|
| Save, restore, move, delete an item, delete a version | `baseVersion` | 409 `version_conflict` |
| Save, restore, move, delete an item, in addition | `baseCollectionId`: the collection the item was in | 409 `changed_since_read` |
| Name, description, repository path or root, publish, unpublish, delete a collection | `baseUpdatedAt` | 409 `changed_since_read` |
| Name, description, repository path of an item, in addition | `baseVisibility`: `private` or `public`, as the collection was then. A client that shows a form names it. Without it, the visibility is not compared | 409 `changed_since_read` when the collection is public now and the base says `private` |
| Publish, or move into a public collection, in addition | `reviewed`: every item with its version and its `updatedAt` | 409 `review_outdated` |

```json
{ "error": "version_conflict", "message": "This item has a newer version.", "details": { "itemId": "0f8fad5bd9cb469fa16570867728950e", "baseVersion": 6, "currentVersion": 7 } }
```

The server does the whole change in one transaction. It locks the row of the owner, checks access again, compares the bases, checks the limits, writes, and moves `updatedAt`. The version is compared before the collection. When any step fails, nothing is changed. [changes.json](changes.json) has cases for the order of two changes.

The collection is a base because it decides who can read the item. Its visibility is one for the texts of an item: publishing does not touch the items, so their `updatedAt` stays, and a text that was written for a private collection would become public without a review. After a `changed_since_read` a client reads the item again and shows the new collection before it sends anything.

**A save is an edit of the base version.** The new version is the base version, minus the files in `deleted`, plus the files in the zip. A file that is in neither stays as it is. So a file that is missing from the zip is never a deletion.

- To rename a file, name the old path in `deleted` and send the file under its new path.
- To change the executable switch, send the file again with the other mode.
- `deleted` with a path that the base does not have, or that is also in the zip, gives `edit_refused`.
- The limits for files and unpacked bytes hold for the zip and also for the result.
- When the result equals the current version, no version is added and the answer is 200 with `created: false`.
- When a client did not get the answer to a save, it sends the save again. On `version_conflict` it reads the item. When the manifest is the one it wanted, the files are saved and there is nothing left to send. That does not prove that this client saved them: another one may have saved the same files with another note.
- When the manifest is another one, somebody else saved in between. A client makes its change again on the files of the current version, and saves with that version as `baseVersion`. It never sends its old files again with only a new number, because that would undo the change of the other person.

Version numbers only grow. The next one is the current number plus one. The current version cannot be deleted, so version 5 uses no number twice.

## Public collections

A new collection is always private. Personal is always private.

Every change that adds files to a collection marked public needs a review by a person, in a browser session:

| Change | How the review is confirmed |
|---|---|
| Publish a collection | `reviewed` with every item: its version and `updatedAt`, as the person saw them. The page reads `GET /items/{itemId}/review` for each |
| Create, save or restore in a public collection | `publicReviewed: true` |
| Move items into a public collection | `reviewed` with every moved item, in the same form |

- Without the confirmation the answer is 409 `review_required` and nothing is saved. `details.reviews` holds name, description, file list and findings of each item, so the page can show them. The page then sends the same request with the confirmation.
- To publish, `reviewed` is a required field, so a missing one gives `invalid_request`. When it is not exactly the current state of these items, the answer is 409 `review_outdated`. A new version moves the version number, and a new name or description moves `updatedAt`, so nothing becomes public that the person has not seen.
- A review covers everything that strangers would see of the item: its name, its description and the whole version that the change would make, also the files that a save keeps. Its file list has no digests.
- Findings are facts, and [findings.json](findings.json) defines each one. A finding names file and line and does not repeat the text. No answer says that something is safe.

Write tokens cannot change anything in a collection marked public. When the owner cannot publish, everything in the table answers 403 `publishing_off`. The owner can still unpublish, move items out and delete.

## Tokens and read links

`POST /tokens` makes both. The secret is in that one answer and nowhere else. Role and scope never change after that: a person makes a new token and revokes the old one.

Both cover only collections of the account that makes them. `tokens` in [changes.json](changes.json) has the cases. A read link covers one collection that is not Personal. It sees current versions only. The page that makes a read link shows the collection name first, as the recipient will see it: an imported name can say more than its owner wants. `lastUsedAt` is written at most once per minute.

## CLI login

1. The terminal makes a PKCE verifier and calls `POST /cli/logins` with the challenge, the machine name, and the role, scope and life it wants.
2. It shows the code as `ABCD-EFGH` and opens `/signin?cli=<loginId>` at its own configured server. The code is never in the address.
3. The person signs in. The page shows machine, network address, role, scope and expiry. The person types the code, may narrow the access, and approves.
4. The terminal asks `POST /cli/logins/{loginId}/token` with the verifier every `intervalSeconds`. 202 means that nobody has decided. 200 holds the token, once.

The login ends after `limits.cliLoginMinutes`, or at wrong try number `limits.cliCodeWrongTries`. `cliLogin` in [changes.json](changes.json) has every state by every event, with the answer. The rules behind it:

- Each change of state is one conditional update of the row. So one request at most approves a login, one at most collects the token, and no wrong try is lost.
- The verifier is checked before the state, and a wrong one always gives 404. Without it nobody learns what became of a login.
- The server keeps a keyed hash of the code, as [sealing.md](sealing.md#the-code-of-a-cli-login) says. It compares code and verifier in constant time.
- The token waits sealed in the login row. It works only after it is collected, and is erased from the row then.
- Until it is collected, an approved login can still end, and its token ends with it. That happens when time runs out, on "sign out everywhere", when the token is revoked, and when its collection or account is deleted. A token that was collected stays.
- The network address comes from the connection, or from the proxy that the operator configured. A header that any client can send is not used.
- Once an account has approved or denied a login, `GET`, `approve` and `deny` answer 404 to every other account.
- A closed login answers with its `reason` until the server deletes its row, for at least `limits.cliLoginMinutes` more.

## Export

`GET /me/export` streams one zip of the account and its library. The upload limits do not apply to it. The zip uses ZIP64 when it needs to, because an account can hold more files than a classic zip can count.

```
account.json                                 ExportAccount
collections.json                             a list of CollectionDetail
items/<name>-<item id>/item.json             ExportItem, its versions by number, smallest first
items/<name>-<item id>/versions/<number>/…   the files, with their execute bit
```

The names on the right are schemas in [openapi.yaml](openapi.yaml). `<name>` is made of the name of the item. Hidden characters, and blanks that are no space, are taken out. Then a hyphen stands for everything that is no letter or digit, and the name is cut to 40 characters. When nothing is left of it, the folder is `<item id>` alone. The id is the last part, so no two items share a folder. Everything comes from one snapshot, so a save during the export is in it completely or not at all. The server holds one version in memory at a time. With `versions=current` only the current version of each item is in it, files and entry alike.

When something fails on the way, the server breaks the stream off before the end record. It does the same when the client takes nothing for `limits.exportStallSeconds`, or when the export takes longer than `limits.exportMinutes`. A client that finds no end record, or files that differ from a manifest, says that the export is incomplete. Tokens, sessions, linked sign-ins and hashes of credentials are never in it.

## Limits

[limits.json](limits.json) is the only place for numbers. Over a limit the server refuses and names the limit by its key.

- A name, description, note, search text, page size or token life over its limit gives `invalid_request` with the field.
- Files, stored bytes, items, collections and tokens over their limit give `limit_exceeded`, with the file when one file is the reason.
- Too many requests give 429 `rate_limited`. `limits.requestsPerMinute` counts per account, apart for its browsers, for its tokens and for each read link, so none of them can keep the owner from revoking it. Without a live credential it counts per network address. `limits.cliLoginsPerMinute` counts per network address too. An IPv6 address counts by its /64. The server works on `limits.uploadsAtOncePerUser` uploads of an account at once, and on `limits.uploadsAtOnce` of all accounts. One more gets the same answer. A client sends one after the other, or waits as `Retry-After` says.
- `limits.requestBytes` for an upload and `limits.jsonRequestBytes` for every other body give 413 `request_too_large`. A body that takes longer than `limits.uploadSeconds` or `limits.jsonRequestSeconds` to arrive gives `invalid_request` with the field `body`. So does a body on an operation that has none. When a refused body goes on for long, the answer has `Connection: close`, and the server closes the connection. A full instance gives 507 `instance_full`.

How they are counted:

- Sizes are the real unpacked bytes. Characters are Unicode code points.
- `limits.storedBytesPerUser` counts every kept version with the bytes of all its files, at least `limits.countedBytesPerVersion` each. A small edit of a large version counts whole. Deleting a version or an item gives the space back at once.
- Every transaction that changes counted bytes locks the `Instance` row first and the row of the owner second. So two accounts cannot both take the last room. The totals need 64 bits.
- A save checks the limits of the version first. Then it compares the result with the current version, and an unchanged one costs nothing. Then come the account and the instance. When both are full, the answer names the account.
- An import may leave an account above a limit. It can read, export, delete and move. New writes that would go above the limit are refused.
- `limits.mailLinkMinutes`, `limits.mailLinksPerAddress` and `limits.signInsPerMinute` are for the sign-in, and `limits.oldDataDays` for the operator. No operation uses them.
- Names are trimmed before they are counted. They hold no control characters and are not empty. A name taken from the files obeys the same rule.
- No text in a request holds a NUL character or half of a surrogate pair: the database cannot keep either one as it was sent.
- `fields` in [changes.json](changes.json) has a case for each rule on text.

## What is left of the 4.x API

[v1.json](v1.json) has the list and the exact bodies. Every old client address answers 410 as JSON, with the upgrade step in both `error` and `message`, because some old clients print one and some the other. `POST /api/cli-auth/revoke` keeps working, so `logout` of an old client still revokes its token. A server moves to 5 only when the clients that these bodies name can be installed. Until then it stays on 4.x.

Old page addresses `/blueprints/<id>` and `/templates/<id>` redirect to the item only after the access check. The id may have `bp_` or `usr_` in front, once. An id with `sys_` was never an item of an account and does not redirect. Without access, and for an unknown id, the answer is the same 404 as for any other address. The cases are under `pages`.
