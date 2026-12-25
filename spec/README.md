# The contract of version 5

Server, importer and clients are built against this folder. When code and contract differ, the code is wrong. When the contract is wrong, change it here first, in its own pull request.

| Read | Data | About |
|---|---|---|
| [api-v2.md](api-v2.md) | [openapi.yaml](openapi.yaml), [errors.json](errors.json), [v1.json](v1.json) | Every operation, error codes, what is left of the 4.x API |
| [api-v2.md](api-v2.md#who-may-do-what) | [access.json](access.json) | Every actor by every action |
| [api-v2.md](api-v2.md#saving) | [changes.json](changes.json) | Cases for bases, review, storage, text fields, tokens and the CLI login |
| [api-v2.md](api-v2.md#public-collections) | [findings.json](findings.json) | The facts that a review shows, and the names and texts that look like secrets |
| [api-v2.md](api-v2.md#limits) | [limits.json](limits.json) | Every number, once |
| [api-v2.md](api-v2.md#files-and-zips) | [paths.json](paths.json), [archive.json](archive.json), [kinds.json](kinds.json) | Path rules, zip rules, what each kind holds |
| [manifest.md](manifest.md) | [manifest.json](manifest.json) | The file list of a version, and when two versions are equal |
| [sealing.md](sealing.md) | [sealing.json](sealing.json), [database.json](database.json) | Encryption at rest, tables and columns |
| [install-paths.md](install-paths.md) | [install-paths.json](install-paths.json) | The only paths a client may write |
| [client.md](client.md) | [client.json](client.json) | Server address, approval, consent, writing files, screen text, exit codes |
| [migration.md](migration.md) | [migration/](migration/) | From 4.x to 5 |
| [tracking.md](tracking.md) | [tracking.json](tracking.json) | The tracking file of 4.x and of 5 |
| [DECISIONS.md](DECISIONS.md) | | What the design left open, and what was chosen |

## Rules for this folder

- A number, code, path or rule stands in one data file. Text points to it by name, like `limits.filesPerVersion`, and does not repeat it as a second source.
- Every example in the data files is a test case. Server, importer and clients run the cases that concern them.
- All rows, names, addresses and keys are made up. Keys are for tests only.
- Large or broken zips are made in the test by [archive-build.mjs](archive-build.mjs) and never committed.

## The test

`npx vitest run tests/spec` checks the contract against itself, and against the Prisma schemas and migrations of 4.x: every table, every column and every value of `TemplateType` needs exactly one rule. `npm test` runs it too.

`tests/spec/reference.ts` holds small versions of the rules, only to prove that the examples are right. It is not product code, and no product code may import it.

When the 4.x schemas leave `prisma/`, move them to a folder for the importer and change `OLD_SCHEMAS` in `tests/spec/migration.test.ts`. Do the same with `publicRepositoryPath` of `src/lib/repository-path.ts`, which the import rules need. The check stays.
