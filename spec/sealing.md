# Sealing

These columns are encrypted before they reach the database: the list `sealedColumns` in [sealing.json](sealing.json), which matches the columns marked `sealed` in [database.json](database.json). All other columns are readable by anyone who holds the database, and the app says so. A copy of the database without the key still shows:

- email addresses, account names, linked sign-ins and all dates
- names and descriptions of collections and items, their kind, and which account they belong to
- names, roles, last four characters and dates of tokens, and machine and network address of CLI logins
- number and size of files per version, whether a sealed value is null, and the exact length of each one. The length of a sealed file list hints at the length of the names in it.

## Layout

A sealed value is a byte string:

| Offset | Bytes | Field |
|---|---|---|
| 0 | 1 | Format, always `0x01` |
| 1 | 8 | Key id: the first 8 bytes of HMAC-SHA-256(key, `lynxprompt key id 1`) |
| 9 | 12 | Nonce: random, new for every write, also when the text did not change |
| 21 | n | Ciphertext, AES-256-GCM, as long as the plain bytes |
| 21 + n | 16 | Tag |

The bound data (the associated data of GCM) is the UTF-8 text `<table>:<column>:<row id>`, for example `Version:note:ver0000000000000000000001`. A value that is copied to another row, column or table does not open.

- Null stays null. An empty text is sealed and is 37 bytes long.
- Text is sealed as UTF-8, the archive as its bytes.
- The row id is chosen before the value is sealed. A row id never changes.
- A value that does not open is an error. The server answers 500 `internal` for that request, logs table, column and row id, and never logs the value, the key id or the plain text. It never returns the raw bytes.

## Keys

`DATA_ENCRYPTION_KEY` is always required, in every environment. It is 64 hex characters. `DATA_ENCRYPTION_KEY_PREVIOUS` is optional and has the same form. New values always use the first one. Opening picks the key by the key id in the value, and an unknown key id is an error.

## Start

`Instance.keyCheck` holds the sealed text `lynxprompt key check 1`.

1. A key that is missing, malformed, a test key of [sealing.json](sealing.json) or equal to the previous key stops the start.
2. When the test value exists, the server opens it with the key that its key id names. When neither key fits or the text differs, the server stops.
3. When there is no `Instance` row, the server serves nothing. Only the fresh-install step and the importer write that row, and only into an empty database with exactly the schema of version 5. The server never makes a new test value for a database that has rows.

## Rewrap

`rewrap` moves every value to the current key. The app can serve while it runs, from step 2 on.

1. Stop every process that has the old key alone. Then start the app with the new key as `DATA_ENCRYPTION_KEY` and the old one as `DATA_ENCRYPTION_KEY_PREVIOUS`. The two kinds never run side by side. A process with the old key alone cannot read new values. It can also write an old one after the last check.
2. Run `rewrap`. It takes the lock that a fresh start and an import take, and stops when another command holds it or when `Instance.readyAt` is null. It also stops when its role may not read every row, so that no value stays behind unseen. It opens each sealed value that has another key id, and seals the same bytes with the current key and a new nonce. It writes the result only if the stored bytes are still the ones it read. It leaves the test value alone.
3. It then reads the key id of every other sealed value again. Only when no other key id is left does it seal the test value with the current key and report success, and only if the stored test value is still the one it read. An interrupted run is started again and does the rest.
4. After the success, take the previous key out of the configuration. Keep it as long as backups made with it exist, and not in the same place as the backups.

Without the previous key the server does not start before a `rewrap` has succeeded, because the test value still needs that key. There is room for two keys only, so a second change of key starts after the first one is complete.

Dates, version numbers and plain bytes do not change.

## The code of a CLI login

A code is short enough to be guessed from a plain hash. `CliSession.codeHash` is therefore keyed: the hex form of HMAC-SHA-256(key, `lynxprompt cli code 1:<login id>:<code>`), with the code in capitals and without spaces and hyphens. While there are two keys, a code is right when it matches under either one. `rewrap` leaves these hashes alone, because a login lasts minutes.

## Test vectors

[sealing.json](sealing.json) has two test keys, values that must open, values that must not, and one code hash. The nonces are fixed there so that the bytes can be compared. Product code has no way to pass a nonce.
