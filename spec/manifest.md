# Manifest

The manifest is the file list of one version. Two versions are equal when their manifests are equal. Zip bytes identify nothing.

```json
{"format":1,"files":[{"path":"SKILL.md","size":7,"sha256":"<64 hex>","executable":false}]}
```

| Key | Value |
|---|---|
| `format` | The number 1 |
| `files` | One entry per file, at least one, no folders |
| `path` | A path that passes [paths.json](paths.json), in Unicode form NFC |
| `size` | Length of the file in bytes, a whole number from 0 |
| `sha256` | SHA-256 of the file bytes, 64 lower-case hex characters |
| `executable` | `true` when the owner execute bit is set, otherwise `false` |

No other keys. A reader refuses a manifest with an unknown format or key.

## Order

Entries are sorted by the UTF-8 bytes of `path`, smallest first. A sort by UTF-16 units, which is what `Array.prototype.sort` does, or by a locale gives another order for some names. [manifest.json](manifest.json) has an example for each case.

## Stored form

The server seals this exact text: UTF-8, keys in the order of the table above, no spaces and no line end, as `JSON.stringify` writes it. So two equal manifests have equal bytes.

## Equality

Sort both, then compare `path`, `size`, `sha256` and `executable` of every entry. Name, description, note, date and version number play no part.

## Where digests may appear

A digest confirms a guess of a short secret. It is shown only to an actor who may read the file itself. It is never in a readable column, a list, a log line, an error, an address or an `ETag`. The file list of a review has none either, because the same list is part of an error.
