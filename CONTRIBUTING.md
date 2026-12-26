# Contributing to LynxPrompt

Thank you for helping with LynxPrompt.

[Development](docs/development.md) shows how to start the server on your machine, run the tests, change a table and build the docs.

## Send a change

1. Fork the repository and make a branch from `main`, such as `feat/compare-folders` or `fix/lost-draft`.
2. Make one change. Keep the style of the files that you edit, and do not format whole files. `npm run lint:fix` repairs what ESLint can repair.
3. Run the tests as in [Development](docs/development.md#test), then `npm run lint` and `npm run typecheck`. CI runs all of them again.
4. Open a pull request. Say first what the problem is, then what you changed.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/), with one of the types `feat`, `fix`, `docs`, `refactor`, `test`, `build`, `ci` and `chore`:

- `feat(cli): show the changes of one item line by line`
- `fix(web): keep the draft when a save fails`

When the code and the contract in [`spec/`](spec/README.md) differ, the code is wrong. A change to the contract changes `spec/`, the server and the client together.

## Where things are

```
src/app/              The pages, and the routes of the API
src/components/       What the pages show
src/lib/              Small functions for the pages. The server uses some of them too
src/server/           The server and the commands of the operator
src/proxy.ts          The addresses that are served
cli/                  The CLI, the npm package lynxprompt
packages/core/        Rules that the server and the clients share
packages/client/      The client that the CLI, the editor extension and the Action use
packages/shared/      Tables of 4.x for the tests of the import
spec/                 The contract of version 5: API, files, places, tracking
prisma/               The database, and the four schemas of 4.x for the tests of the import
charts/lynxprompt/    The Helm chart
docs/                 The pages of the docs site
tests/                Vitest tests, and the Playwright journeys in tests/web
```

## Add an agent

1. Add its places to `spec/install-paths.json`, with the page of the vendor that names them in `source`.
2. Run `npx vitest run tests/spec tests/core tests/client`. `tests/client` needs the built CLI and a database, as in [Development](docs/development.md#test).

## Report a bug or ask for a feature

[Reporting a bug](docs/troubleshooting.md#reporting-a-bug) lists what helps us to find a bug. For a feature, open an issue that says what you want to do and what stops you today. Report a security problem as in [SECURITY.md](SECURITY.md), never in an issue.

## Rules

Be respectful and inclusive. We follow the [Contributor Covenant](https://www.contributor-covenant.org/).

By contributing, you agree that your contributions are licensed under the GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later).
