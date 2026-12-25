# API v2

[openapi.yaml](openapi.yaml) lists every operation with its request, answers and error codes. This page holds the rules that belong to more than one operation. OpenAPI 3.1 was chosen because the clients can take their types from it.

The base is `/api/v2`. Bodies are JSON in UTF-8, apart from files. Unknown fields are refused with `invalid_request`. Every answer has `Cache-Control: no-store` and no `ETag`, because a tag made from content would confirm a guess of it. There are no CORS headers. Sign-in itself stays with Auth.js under `/api/auth/` and is not part of this contract.

## Who is asking

| Credential | Sent as | Actor |
|---|---|---|
| Browser session | Session cookie | The account |
| Write token, read token | `Authorization: Bearer lp_<64 hex>` | One machine of the account |
| Read link | `Authorization: Bearer lpr_<64 hex>` | A person without an account |
| None | | The public |

- A request with an `Authorization` header is judged by that header alone. When it is not live, the answer is 401 `invalid_credential`. It never falls back to the cookie or to public access.
- A token is 32 random bytes. The server keeps the SHA-256 of the whole string. Tokens of 4.x keep working, because their stored hash is copied.
- A read link is the address `/share#lpr_…`. Browsers do not send the part after `#`. The page reads it and sends it in the header. It must not store it or put it in another address.
- Every browser write needs an `Origin` header that equals the configured origin exactly. A missing one is refused with 403 `origin_refused`. Requests with a token do not need it.

## Who may do what

[access.json](access.json) has a cell for every actor and every action. An operation names its actions in `x-access`.

- No access answers 404 `not_found` with the same bytes as for an id that does not exist. That is also the answer when a read token tries to write. A client that wants to explain this asks `GET /me` first, which tells role and scope.
- An operation that never takes anonymous requests answers 401 `sign_in_required` when there is no credential, before it reads any row.
- `repositoryPath`, `repositoryRoot`, `email` and storage in use are left out of an answer when the actor may not see them. They are not null then.
- No token and no read link reaches an old version.

Checks run in this order: credential, `Origin`, shape of the request, access, all the rest.

## Errors

```json
{ "error": "limit_exceeded", "message": "docs/big.bin makes this version larger than 5,000,000 bytes.", "details": { "limit": "unpackedBytesPerVersion", "max": 5000000, "actual": 5100000, "path": "docs/big.bin" } }
```

Clients branch on `error`. The codes, their status, and the keys and shapes of `details` are in [errors.json](errors.json). `onEveryOperation` lists the codes that any operation can give, and `x-errors` lists the rest. A list in `details` names every problem of that code. When unpacking stops at a limit, `actual` is the count at that moment.

A path in an answer or a message can hold any character that a zip can hold. Clients show control and hidden characters in a visible form.

## Pages

Lists take `limit` and `cursor`, and answer `{ "data": [...], "nextCursor": "..." }`. `nextCursor` is null on the last page. A cursor is opaque and only valid with the same filters. Rows that change while a client pages may appear twice or not at all.

Lists hold readable columns only. The file list, the note and the repository path are in the answer for one item or one version. For `status`, a client compares the `version` in the item list with its tracking file. It opens an item only when the two differ.

## Files and zips

Files travel as a zip, never inside JSON. An upload is `multipart/form-data` with the part `meta` (JSON) and the part `archive` (zip). A download is a zip with the files at its root.

- [archive.json](archive.json) says how a zip is read and in which order the checks run.
- [paths.json](paths.json) holds the path rules. They are checked on all files that result from the change.
- [kinds.json](kinds.json) says which files each kind holds.
- The server keeps files as they are. It never changes line ends, never fills in `[[NAME|default]]`, and never drops a file. System and git files are refused with `junk_files`. The client shows that list and sends the zip again without them.
- A client checks a download against the limits, the path rules and the manifest before it writes the first file.

`repositoryPath` is the folder of a single-file item in its repository. It is empty for the root, or it passes the path rules. `repositoryRoot` is free text that helps the person recognise the repository. No client uses it as a path.

The kind of an item never changes. "Convert to a skill" creates a new item.

## Saving

Every change names what it is based on.

| Change | Names | When it is outdated |
|---|---|---|
| Save, restore, move, delete an item, delete a version | `baseVersion` | 409 `version_conflict` |
| Name, description, repository path or root, publish, unpublish, delete a collection | `baseUpdatedAt` | 409 `changed_since_read` |
| Publish, in addition | `reviewed`: every item with its version | 409 `review_outdated` |

```json
{ "error": "version_conflict", "message": "This item has a newer version.", "details": { "itemId": "0f8fad5bd9cb469fa16570867728950e", "baseVersion": 6, "currentVersion": 7 } }
```

The server does the whole change in one transaction. It locks the row of the owner, checks access and limits again, compares the base, writes, and moves `updatedAt`. When any step fails, nothing is changed.

**A save is an edit of the base version.** The new version is the base version, minus the files in `deleted`, plus the files in the zip. A file that is in neither stays as it is. So a file that is missing from the zip is never a deletion.

- To rename a file, name the old path in `deleted` and send the file under its new path.
- To change the executable switch, send the file again with the other mode.
- `deleted` with a path that the base does not have, or that is also in the zip, gives `edit_refused`.
- When the result equals the current version, no version is added and the answer is 200 with `created: false`.
- When a client did not get the answer to a save, it sends the save again. On `version_conflict` it reads the item. When the manifest is the one it wanted, the files are saved and there is nothing left to send. That does not prove that this client saved them: another one may have saved the same files with another note.

Version numbers only grow. The next one is the current number plus one. The current version cannot be deleted, so no number is used twice.

## Public collections

A collection is public for others while its visibility is `public` and its owner may publish. A new collection is always private. Personal is always private.

Every change that adds public bytes needs a review by a person, in a browser session:

| Change | How the review is confirmed |
|---|---|
| Publish a collection | `reviewed` with every item and version. The page reads `GET /items/{itemId}/review` for each |
| Create, save or restore in a public collection | `publicReviewed: true` |
| Move items into a public collection | `publicReviewed: true` |

Without the confirmation the answer is 409 `review_required`. `details.reviews` holds the file list and the findings, so the page can show them. For a create or save these are the bytes just sent. Nothing is saved. The page then sends the same request with `publicReviewed: true`.

Findings are facts: a script, a program, a hook, an MCP command, a `!` line, a hidden character, secret-like text. A finding names file and line and does not repeat the text. No answer says that something is safe.

Write tokens cannot change anything in a public collection.

## Tokens and read links

`POST /tokens` makes both. The secret is in that one answer and nowhere else. Role and scope never change after that: a person makes a new token and revokes the old one.

A read link covers one collection that is not Personal. It sees current versions only. `lastUsedAt` is written at most once per minute.

## CLI login

1. The terminal makes a PKCE verifier and calls `POST /cli/logins` with the challenge, the machine name, and the role, scope and life it wants.
2. It shows the code as `ABCD-EFGH` and opens `<configured server>/signin?cli=<loginId>`. The code is never in the address.
3. The person signs in. The page shows machine, network address, role, scope and expiry. The person types the code, may narrow the access, and approves.
4. The terminal asks `POST /cli/logins/{loginId}/token` with the verifier every `intervalSeconds`. 202 means that nobody has decided. 200 holds the token, once.

The login ends after `limits.cliLoginMinutes`, or at wrong try number `limits.cliCodeWrongTries`. The server keeps only a hash of the code. The token waits sealed in the login row until it is collected, and is erased from the row then. If nobody collects it in time, it is revoked. 410 `login_closed` has a `reason`: `expired`, `denied`, `collected` or `too_many_tries`.

## Export

`GET /me/export` streams one zip. The upload limits do not apply to it.

```
account.json                          id, name, email, dates
collections.json                      id, name, description, visibility, repository root, dates
items/<item id>/item.json             name, kind, description, collection id, repository path, dates,
                                      and per version: id, number, date, note, manifest
items/<item id>/versions/<number>/…   the files
```

With `versions=current` only the current version of each item is in it. A zip without its end record is incomplete, and the client says so. Tokens, sessions and hashes are never in it.

## Limits

[limits.json](limits.json) is the only place for numbers. Over a limit the server refuses and names the limit by its key.

- A name, description, note, search text, page size or token life over its limit gives `invalid_request` with the field.
- Files, stored bytes, items, collections and tokens over their limit give `limit_exceeded`, with the file when one file is the reason.
- `limits.requestBytes` gives 413 `request_too_large`. A full instance gives 507 `instance_full`.

How they are counted:

- Sizes are the real unpacked bytes. Characters are Unicode code points.
- `limits.storedBytesPerUser` counts every kept version, at least `limits.countedBytesPerVersion` each. Deleting a version or an item gives the space back at once.
- An import may leave an account above a limit. It can read, export, delete and move. New writes that would go above the limit are refused.
- `limits.mailLinkMinutes` is for sign-in by mail and `limits.oldDataDays` for the operator. No operation uses them.
- Names are trimmed before they are counted. They hold no control characters and are not empty.

## What is left of the 4.x API

[v1.json](v1.json) has the list and the exact bodies. Every old client address answers 410 as JSON, with the upgrade step in both `error` and `message`, because some old clients print one and some the other. `POST /api/cli-auth/revoke` keeps working, so `logout` of an old client still revokes its token.

Old page addresses `/blueprints/<id>` redirect to the item only after the access check. Without access they answer the same 404 as any other address.
