# Changelog

All notable changes to LynxPrompt will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

From 3.0.0 the web app and the CLI share one version and one release: the `vX.Y.Z` tag, the Docker image `drumsergio/lynxprompt:X.Y.Z` and `lynxprompt@X.Y.Z` on npm. Each `## [X.Y.Z]` section below covers both and becomes that release's notes. Before 3.0.0 the app and the CLI had their own version lines (`app-v*` and `cli-v*` tags).

## [Unreleased]

## [5.0.0] - 2026-12-27

Version 5 is a private home for the files that steer coding agents: skills, instructions such as `AGENTS.md`, agents and MCP configurations. It keeps whole folders with every version, and encrypts them in the database. The website, the API and `lynxp` are new. The wizard and the blueprint pages of 4.x are gone.

### Upgrade notes

**Version 5 is a new installation next to 4.x.** Do not raise the version in your compose file or Helm release. [UPGRADING.md](https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md#50) has the steps:

- Update 4.x to 4.1.0 first. The import does not accept an older release.
- Version 5 needs a new database and a data key, `DATA_ENCRYPTION_KEY`. Without that key the contents are lost, so keep a copy of it in a safe place.
- One offline import copies the accounts, the tokens and the blueprints. Your 4.x databases do not change, so you can go back.
- Everyone signs in again. Some settings have new names.
- Some parts of 4.x are gone, such as teams, the blog and SSO. If people still need one of them, stay on 4.x for now.

**Update the clients right after the server.** A server of version 5 answers 410 to every older client, and the new clients need a server of version 5:

| You use | Take |
|---|---|
| `lynxp` | Version 5 |
| The VS Code extension | Version 5. It does not keep the links of 0.1 |
| `lynxprompt-action` | Version 2. It only checks and compares |
| `lynxprompt-mcp` | `npx -y lynxprompt mcp` |

If you only use `lynxp` with someone else's server, wait until that server runs version 5. Until then, `npm install -g lynxprompt@4` keeps the old one.

### Added
- **The website of version 5:** drop a folder, a zip or a file, look at what was found, and save it with its install command. The page says so when the collection already has an item with that name. The editor has a file tree, a preview, a draft for each tab and a way to join your edit with a newer version. Every item has a history, a comparison of two versions and a restore. Collections open to one group with a read link, or to everyone after a review of their files. It is dark by default, has a light theme, and works with a keyboard, a screen reader and at 360 px.
- **`lynxp` for version 5:** `login`, `logout`, `push`, `pull`, `status`, `diff`, `check` and `mcp`. It works with whole folders, so a skill keeps its scripts and pictures. One item can be in several places. `pull` never replaces a file that you changed without `--replace`, `--keep` takes only the files that you did not change, and it asks before it installs files of someone else, except for instructions such as `AGENTS.md`. `push` names every file that goes up for the first time, and asks about text and file names that look like a password or key. `lynxp pull <address of a page>` works for any server without setting it up first. Every command but `mcp` takes `--json`, and the exit codes are 0, 1 and 2. [Its page](https://github.com/GeiserX/LynxPrompt/blob/main/cli/README.md) has all of it.
- **`lynxp mcp`:** an MCP server on standard input and output with `search` and `get_item`, and with `save_item` only after `--write`. If its login changes to one that may be for another account, the next save stops and says so. It replaces the package `lynxprompt-mcp`.
- **API v2** for collections, items, versions, tokens and accounts. `spec/openapi.yaml` describes it. A refusal says in words what is wrong, in which file or field, and what the limit is.
- **`lynxprompt/client`:** the npm package also holds the client itself with its types, for the editor extension, the GitHub Action and your own programs.
- **Encryption in the database:** file contents, paths and notes are encrypted before they are stored, in one database instead of four.
- **Commands in the image:** `fresh`, `import`, `migrate`, `rewrap` and `admin` run from the same image as the server, so nobody needs a checkout or a build tool. `import` compares every record before the new database opens. `migrate` makes and updates the tables in one step under a lock. `rewrap` changes the data key, and `admin <account id>` makes an account an admin.
- **Two logins for the database.** The server signs in with one that reads and writes rows, and cannot change a table. Only the commands get the owner. `fresh`, `import` and `migrate` make the login of the server, and the server refuses to start with one that can do more. The compose file takes `DB_PASSWORD` and `DB_OWNER_PASSWORD`. Your own PostgreSQL needs `DATABASE_URL` and `DATABASE_OWNER_URL`.
- **A compose file for the upgrade:** `docker-compose.upgrade.yml` loads dumps of a 4.x installation into a throwaway PostgreSQL and imports them. It never opens the databases of 4.x.
- **New pages in the docs** for backup, Kubernetes and troubleshooting, and a new usage page. CI runs the documented commands of the installation and the upgrade as they are written, with a real 4.1.0 as the start.
- `env.example` lists every setting once, with a line that says what it does.
- The review of files finds more hidden characters: blank fillers, variation selectors that hide a text, and a carriage return inside a line. It also names files such as `.env` or `id_rsa`, and files whose header cannot be read for sure. It knows the keys of more services, and a password with a digit in an address. The website asks before it saves what looks like a password or a key.
- `TERMS_FILE` and `PRIVACY_FILE` give the server your own legal pages. Before people make something public, the website links to your terms for what others may do with it. `CONTACT_EMAIL` is the contact address that the website shows.

### Changed
- **The Docker image** holds the server and its commands only. It starts with `node server.js`, checks the database and the key, and stops with a message when they do not match. `fresh` or `import` creates the tables before the first start, and `migrate` updates them. A restore that stopped, a database of 4.x and one of a newer version are refused.
- The image has no package manager, its files belong to root, and its base image is pinned by digest. The release tag appears on Docker Hub only after the image is checked and signed.
- **The compose file** has the name `lynxprompt5`, one database, a database network without a way out, and containers with a read-only root file system and no capabilities. Its volumes have fixed names that no volume of 4.x has. It listens on `127.0.0.1:3000`. `LISTEN` changes that. No secret has a default, and a missing setting stops the start with what to do.
- **Helm chart 1.0.0:** all secrets come from one Secret of yours (`existingSecret`), and all other settings are under `settings`. It refuses values of chart 0.x, unknown values, secrets under `settings`, and an upgrade of any release in the cluster that it cannot tell to be version 5.
- **`TRUSTED_PROXY` no longer has a default.** It was `1`. The compose file and the chart ask for it: the number of proxies in front, `cloudflare`, or `0` for none. In another setup, the start writes a warning without it, and rate limits count by the address of the connection. A value that names no proxy stops the start.
- **A setting that is on or off takes `true` or `false`.** With any other value, also with `1`, the server does not start and names the setting.
- When the server or a command cannot connect to the database, it says why and which setting to look at.
- The server sends mail only over TLS. For a mail server that has none, such as a relay on your own machine, set `SMTP_REQUIRE_TLS=false`.
- Sign-in is by email link, GitHub or Google. An email link opens a page with a button, and only the button signs in. The CLI signs in with a code and PKCE.
- The API of 4.x (`/api/v1`, the old CLI login) answers 410 and names the upgrade and `/api/v2`. An old client can still revoke its own token, and old item addresses lead to the item.
- **`lynxp` needs Node 22 from 22.21 on, or Node 24.5 or newer.** The package no longer has dependencies. It takes 0.6 MB on disk, and 4.1.0 took 9.4 MB with 41 packages.
- `lynxp` uses the login of 4.x until you run `lynxp login`. Links in `.lynxprompt/blueprints.yml` move to `.lynxprompt/items.json` with the next `pull` or `push`, after a comparison and one question. The old file does not change.
- **`lynxp check` no longer has `--ci`, because it always works as a gate.** It fails on hidden characters, as `check --ci` did, and it fails when it finds nothing to check. It also fails when a linked file differs from its version.
- `LYNXPROMPT_TOKEN` needs `LYNXPROMPT_API_URL` next to it.
- The address of a server starts with `https://`. Plain `http://` works for this computer, and for a private network after one yes.
- With Umami set up, the website counts a visit with one request of its own and does not load the script of Umami. The settings stay as they are, but a proxy in front of Umami must let `api/send` through.
- The server no longer resizes images, and `/_next/image` answers 404. So it fetches nothing from other servers for a page.
- A Markdown file that is longer than 50,000 characters, or made to take long, is shown as its source. A link whose words name another place says where it leads.

### Removed
- The web app of 4.x: both wizards, the blueprint pages, hierarchies, teams, the blog, the support forum, public profiles, favourites, in-app docs and uploads.
- The commands `wizard`, `init`, `analyze`, `convert`, `merge`, `import`, `search`, `list`, `hierarchies`, `link`, `unlink`, `sync`, `whoami` and `config` of `lynxp`. Each old name prints one line that says what to use now.
- Sign-in with passkeys and SSO, and federation between instances.
- The compose file with four databases, the start script of the image and its automatic migration, `npm run db:push`, the seed and baseline scripts, and the build argument `APP_URL`.

## [4.1.0] - 2026-12-25

4.1.0 makes the CLI ask before it writes files that can run commands, before it replaces a blueprint through a link it does not know, and before it sends more than the file you named. The web app and the API check repository paths with the same rules as the CLI. No database migrations and no new environment variables.

### Upgrade notes

Scripts that run `lynxp pull` or `lynxp sync` without a terminal need `--allow-commands` for files that can run commands (MCP configs, tool settings, and skills, commands or subagents that run shell commands or set hooks, MCP servers or permissions such as `allowed-tools`), also with `--yes`. API clients that send a `repository_path` outside the rules now get a 400 instead of a blueprint without a path. `lynxp sync` also needs `--yes` there to push, or to take updates from a blueprint the account does not own, unless the link was made on that computer. `lynxp wizard -y` needs `--force` to replace a file, and exits with code 1 when it keeps one. `lynxp push` needs `--only-skill-md` for a skill that has other files.

`lynxp push` and `lynxp sync` treat a link in `.lynxprompt/blueprints.yml`, and for `push` a blueprint found by the file's path, as unconfirmed until you use it on that computer. A CI runner is a new computer each time: pass `--yes` for a private or team blueprint, and `lynxp push --force` for a public one. `--force` also skips the check for newer changes in the cloud. `lynxp push` without a terminal refuses a file that links outside the project, also with `--yes`.

`lynxp login` needs the CLI's server URL to match the address the server signs users in at; if it does not, the CLI prints the `lynxp config set-url` command to run.

### Changed
- `lynxp pull` names each file that can run commands and asks before it writes it, and warns about hidden Unicode characters. It asks once per blueprint, before the first write, and the question covers the copies for other tools. `--allow-commands` answers yes.
- Creating or editing a blueprint with a repository path the rules refuse answers 400 and names the rule, instead of saving it without a path. A path stored earlier does not block other edits.
- `lynxp sync` asks once per file before it pushes the file, and before a blueprint you do not own replaces it, unless you made the link on this computer with `pull`, `push`, `link` or the wizard. `--yes` answers yes, except for a push to a public blueprint, and `--allow-commands` covers files that can run commands. The answer is remembered once the write or the upload succeeded, and a yes to updates from a blueprint you do not own is no yes to push to it.
- `lynxp push` and `lynxp push --all` ask the same question before they replace a blueprint through a link you did not make on this computer, or one they find on the server by the file's path. For a public blueprint, `--yes` is not enough: answer in a terminal or pass `--force`.
- `lynxp push --all` skips links and names them. `lynxp push <file>` names the real file and asks when a link leads outside the project, to a file that holds no instructions, or to a settings file under the name of another kind of file.
- `lynxp login` no longer uses the `open` package. It starts the system's own opener, and on WSL it prints the address for you to open.
- `lynxp wizard -y` keeps a file that already exists. The new `--force` replaces it.
- `lynxp push` stops when a skill has files besides its `SKILL.md`, because a blueprint cannot hold them, and names them. The new `--only-skill-md` pushes the `SKILL.md` without them. `lynxp push --all` leaves such a skill out and exits with code 1. `lynxp sync` still pushes the `SKILL.md` of a tracked skill and names what it did not send.
- The check for possible secrets also reads quoted names, as in JSON MCP configs, `Bearer`, `Basic` and `Token` values, and keys with a short prefix such as `v1.`. It no longer reports names such as `bypass`. A blueprint that passed before can now need `--allow-sensitive`.

### Fixed
- `lynxp push` applies `--visibility`, `--name`, `--description` and `--tags` to a blueprint that already exists, and prints its visibility. With `--all`, the options also apply to every file, and `--name` still names only the hierarchy.
- The copies of a skill for other agents (`.agents/skills`, Kiro, Firebender) keep `disable-model-invocation` and `user-invocable`. To update copies already in a project, run `lynxp push` on the skill or `lynxp pull --yes`.
- Cancelling the first questions of `lynxp push` (what to push, name, visibility) stops it before anything is sent. A no to replacing one blueprint in `lynxp push --all` leaves out that file only.
- `lynxp push` records a file as synced only after the server accepts it, so a refused upload no longer lets the next `lynxp sync` replace local edits.
- Repository paths follow one set of rules in the web app, the API and the CLI (`packages/shared/src/repository-path.ts`): relative, `/` separators, inside the repository, and never in a `.git` folder or `.github/workflows`. `lynxp pull` and `lynxp sync` also check where symlinks lead, for `<file>.remote` and `.lynxprompt/blueprints.yml` too.
- `.lynxprompt/blueprints.yml` keeps the entries the CLI does not use, with their variables and checksums, when the CLI saves the file.
- `lynxp pull --yes` no longer replaces a skill with its shorter copy when `.agents/skills` and `.claude/skills` link to the same folder.
- `lynxp login` opens only a sign-in page on the server the CLI is set to, and starts the system's browser opener without a shell. The whole login stays with that server, also when the saved server changes meanwhile.
- The CLI replaces a file instead of writing into it, so another hard link of the file keeps its content and an interrupted write leaves the old file whole.
- `lynxp sync` updates the `.claude/skills` copy of a skill that was the same as the synced one.
- `lynxp sync` can push a public blueprint again after `lynxp push --visibility` made it private or team.
- `lynxp wizard`, its drafts and `lynxp import` do not write through a link that leads outside the project.
- `LYNXPROMPT_API_URL` can end in a slash.
- The CLI keeps a login on the server that issued it when a request is redirected, and names the new address instead. https://lynxprompt.geiser.cloud and https://lynxprompt.com count as one server, so a CLI set to the first one stays signed in through the redirect.

## [4.0.0] - 2026-12-22

### Upgrade notes

Remove `ENABLE_AI`, `AI_MODEL` and `ANTHROPIC_API_KEY` from your environment and `app.enableAi`, `ai.anthropicApiKey` and `ai.model` from your Helm values. Revoke the Anthropic key if nothing else uses it. Existing blueprints need no migration. Upgrade the CLI alongside the server because older clients still offer the `ai:` shortcut and receive a 404 when they use it.

### Removed
- The built-in AI editor in the blueprint editor and wizard, the CLI wizard’s `ai:` shortcut, `POST /api/ai/edit-blueprint`, the public `enableAI` flag and `@anthropic-ai/sdk`. LynxPrompt no longer sends blueprint content to Anthropic. The privacy policy and DPA reflect this change. You can still generate configuration files for Claude Code and all other supported platforms.

### Changed
- In `lynxp wizard`, “Write custom content” now accepts multiple lines for new files, just as it does for existing files. Type `EOF` on a line by itself to finish.

## [3.4.0] - 2026-12-22

3.4.0 adds per-host Umami analytics, closes the `mysql2` and `unzipper` security advisories, and updates the Discord link and self-hosting docs. No database migrations and no new required environment variables.

### Added
- **Analytics:** `UMAMI_WEBSITE_IDS_BY_HOST` maps lowercase hostnames to separate Umami website IDs, falling back to `NEXT_PUBLIC_UMAMI_WEBSITE_ID` for unlisted hosts. The documentation site now also loads self-hosted Umami analytics.
- **Self-hosting resources:** added a Tools & Discounts guide (`docs/tools.md`), a README section, and a tools card on `/support` pointing self-hosters to hosting and monitoring options.

### Fixed
- **Discord invite:** updated the footer and FAQ Discord links to the OwnDataClub server.

### Security
- **Web image (`mysql2`):** raised the `mysql2` override from `^3.24.3` to `^3.25.0` (resolving to `3.27.0`) to close GHSA-f763-mv98-7rv9 / CVE-2026-139877 (SQL injection under MySQL's `NO_BACKSLASH_ESCAPES` mode). LynxPrompt uses PostgreSQL, so the vulnerable path is not reachable, though the `3.3.2` image shipped `mysql2` `3.24.3` via Prisma.
- **CLI (`unzipper`):** updated `unzipper` to `0.12.5` to close a Zip Slip arbitrary file-write advisory.
- **Dependencies:** bumped `semver` in the CLI to `7.8.6`, applied security dependency updates, and rolled up minor and patch dependency bumps (including `zensical` `0.1.7`).

## [3.3.2] - 2026-12-04

3.3.2 makes lynxprompt.com the official LynxPrompt domain again. No database migrations.

### Upgrade notes

**1. Upgrade the CLI to go back to lynxprompt.com.** CLI 3.3.1 and earlier use https://lynxprompt.geiser.cloud as the default server. CLI 3.3.2 changes a saved https://lynxprompt.geiser.cloud server to https://lynxprompt.com when it starts, and moves the login with it. You do not need to log in again. If you held a different login for each address, the CLI keeps the lynxprompt.com login and tells you once how to switch accounts.

**2. Custom servers stay as they are.** The CLI changes only a saved lynxprompt.geiser.cloud address, so a self-hosted server URL does not change. A saved lynxprompt.geiser.cloud login still moves to lynxprompt.com, even when your saved server is a custom one. The CLI drops that login instead when lynxprompt.com already has one. To use lynxprompt.geiser.cloud again after the upgrade, log in again. The CLI never changes `LYNXPROMPT_API_URL`. While `LYNXPROMPT_API_URL` points to lynxprompt.geiser.cloud, the CLI keeps the login for that address.

### Fixed
- **Hosted instance:** the app, the CLI and the federation registry use lynxprompt.com as the default again, and the @lynxprompt.com contact addresses are back.

## [3.3.1] - 2026-10-29

3.3.1 lets an instance last run on a release before 2.0.49 upgrade. No new migrations.

### Fixed
- **Upgrades from old releases:** a database a release before 2.0.49 built with `prisma db push` stopped the container at start, because its blueprint tiers were still named SIMPLE and ADVANCED. The entrypoint now renames them to SHORT and LONG and keeps every blueprint's tier. A database that also holds rows of a removed feature (seller payouts, blueprint prices) still stops, lists what would be dropped and leaves that database as it was; back it up and start once with `BASELINE_ACCEPT_DATA_LOSS=true` (docs/troubleshooting.md).

## [3.3.0] - 2026-10-29

3.3.0 fixes what the 2026-10-29 gap review found after 3.2.1: team blueprints now stay with the team, the CLI sees every tool's files, and one repository gets one hierarchy however it was cloned. No database migrations.

### Upgrade notes

**1. Team blueprints belong to the team.** A blueprint shared with a team (TEAM visibility, or PUBLIC with a team) is handed to the team admin who joined first when its author is removed from the team, leaves it, or deletes their account. Before, the former member kept editing rights and teammates kept pulling whatever they wrote, while no admin could touch it. Team admins can now edit and delete their team's blueprints through the API and the CLI; the web Edit button still shows only for the owner. A PRIVATE blueprint stays its owner's.

**2. One hierarchy per repository.** `lynxp push` now normalizes the git remote before hashing it, so SSH, https and `.git` clones of one repository share a hierarchy, the same key lynxprompt-action v1.1.3 and the VS Code extension 0.1.77 use. A hierarchy made under the old key keeps being used, so nothing moves.

**3. Rollback guard.** From this image on, the container refuses to start when the database holds a finished migration the image does not ship, instead of starting and failing every sign-in. Rolling back to 3.2.1 or older still needs the pre-upgrade backup (see RELEASING.md).

**4. Retired config types.** New blueprints of the Continue, Cody, Void and Tabnine config types are refused. Existing ones keep saving and now download as their own file instead of `AGENTS.md`.

### Fixed
- **CLI:** `lynxp status` and the `lynxp link` picker read the shared platform table, so Kiro, Devin, Gemini CLI, Roo, Trae and Cline files show up; `link` refuses a folder. Blueprint names and descriptions from the server are printed without terminal escape sequences in `link`, `status`, `hierarchies` and `list`. `lynxp list` suggests `lynxp wizard`, and `list` and `search` link to the configured instance. The wizard no longer loops forever in a terminal that reports zero columns.
- **Web and API:** blueprint names lose control characters on create and update; descriptions keep newlines and tabs. Unlinking a sign-in provider removes one account and refuses to leave you with no way back in (a verified email counts only while email sign-in is on). The web wizard's zip dialog and tool grid handle drafts saved with a retired tool. Support post authors see only the statuses they can set, and a refused change shows its error.
- **Blog:** inline code inside a link URL can no longer reach the `href`, and the RSS feed escapes descriptions instead of wrapping them in CDATA.

## [3.2.1] - 2026-10-29

3.2.1 fixes what the 2026-10-29 review of the LynxPrompt repositories found in the app and the CLI. One fix is a security fix: a cloned repository could make `lynxp sync` write outside the project. No database migrations.

### Upgrade notes

**1. `lynxp sync` and the other tracker commands stay inside the project.** `.lynxprompt/blueprints.yml` is committed with the repository, and until now its paths were joined to the project folder without a check. An entry such as `../../.codex/config.toml` could merge a public blueprint's MCP server into your global Codex config. Entries whose path leaves the project, through `../`, an absolute path or a symlink, are now ignored with a warning. A tracked file you symlinked outside the project on purpose is ignored too.

**2. Readers who don't own a blueprint see a little more of its path.** Since 3.2.0 they got the tool file of an MCP config or a subagent and nothing else. They now also get the command or rules folder and the file in it (`.gemini/commands/deploy.toml`) and a tool's own file (`CRUSH.md`), so a pull writes them where the tool reads them instead of `ai-config.md`. The owner's folders in front are still hidden.

**3. `POST /api/auth/passkey/authenticate/options` needs a signed-in session** and builds the allowed credentials from it. It no longer accepts an email in the body, which let anyone check whether an address had passkeys.

**4. Self-hosting.** The compose file no longer pins `linux/amd64`, so arm64 hosts pull the native image. `SUPERADMIN_EMAIL` alone now sets the admin (`ADMIN_EMAIL` still wins when both are set). The support seed honours `DB_SSL`.

### Fixed
- **CLI:** a saved lynxprompt.com address always moves to https://lynxprompt.geiser.cloud, even when both hosts held a login; the CLI keeps the new host's login and says so once. `.warp/.mcp.json` is read as Warp's file. `lynxp convert` turns a Gemini TOML command into Markdown instead of copying raw TOML. `lynxp diff <id>` compares against that blueprint's own file. A push no longer overwrites a hand-written `.claude` skill or subagent from its shorter `.agents` copy. The wizard's Cloud Sync saves the right type and uploads the file exactly as written.
- **Web and API:** `GET /api/user/favorites` and the dashboard drop favorites you can no longer read. Blueprint pages show the author's display name and hide `authorId` for private profiles. Federation registration and heartbeat, and SSO identity-provider fetches, stop after 10 seconds and 64 KB. Download IP hashes are erased after the one-hour dedup window.
- **Docs and legal pages:** the API docs, `llms-full.txt`, the cookies, privacy and terms pages and the DPA (now 1.2) match what the code does and stores. The sitemap has no dead URLs. Homebrew installs with `brew install GeiserX/lynxprompt/lynxprompt`.
- **Releases:** a manual "Publish CLI" run with no version can no longer move Homebrew, the AUR and Snap back to an older version. A merge can no longer cancel a pending release. Third-party actions are pinned to commits. The Homebrew formula declares `AGPL-3.0-or-later`.

### Security
- `@simplewebauthn/server` resolves to 13.3.3 everywhere; an old 9.x copy pulled in by the auth adapter is gone (GHSA advisory on attestation trust anchors).

## [3.2.0] - 2026-10-29

3.2.0 moves the official instance to https://lynxprompt.geiser.cloud before lynxprompt.com lapses in December 2026. It also stops showing other people the folder a blueprint was pushed from, drops device tracking nothing used, and refreshes the platform list.

### Upgrade notes

**1. Back up the users database before you start the new image.** Migration `20261028190148_drop_device_tracking` drops the `KnownDevice` table and four `Session` columns (`deviceHash`, `deviceName`, `ipHash`, `isNewDevice`). Sessions survive it. The dropped data is gone for good, so only a backup takes you back to 3.1.0.

**2. The official instance is https://lynxprompt.geiser.cloud.** A CLI whose saved `apiUrl` is https://lynxprompt.com switches to the new address, login included, on its first run after the update. A self-hosted URL and `LYNXPROMPT_API_URL` are left alone. lynxprompt.com keeps serving the API until the domain lapses. Contact for privacy, legal, support and security is now lynxprompt@geiser.cloud.

**3. `repositoryPath` is hidden from people who don't own the blueprint.** `GET /api/blueprints/[id]` and `GET /api/v1/blueprints/[id]` return the full path only to the owner and members of the blueprint's team. Anyone else gets just the tool file for an MCP config or a subagent (for example `.gemini/settings.json`), so downloads keep their format, and nothing for every other type. `lynxp pull` then writes the type's default file.

**4. Platform changes.**
- **Firebase Studio is retired.** It stopped taking new workspaces on 2026-06-22. `firebase` now generates `AGENTS.md`.
- **Amazon Q is retired** in favour of Kiro. `amazonq` now generates Kiro steering files.
- **Roo Code is now Zoo Code**, its maintained fork, which reads the same `.roo/` folders. The `roocode` id and `ROO_RULES` blueprints are unchanged.
- Stored blueprints of the retired types still load, push and pull.

### Added
- **Grok Build** (`grok`) and **Pi** (`pi`) as platforms. Both read `AGENTS.md`, so they add no file of their own. `lynxp push` reads `.grok/rules/` and `.grok/skills`.

### Removed
- **`POST /api/auth/device`**, the `KnownDevice` table and the device columns on `Session`. Nothing called the route since 3.1.0.

## [3.1.0] - 2026-10-28

3.1.0 keeps one copy of the rules in `AGENTS.md`, which most coding agents now read by themselves. It also writes skills, subagents and MCP servers where each agent looks for them, and retires five dead platforms.

### Upgrade notes

**1. Back up the app and users databases before you start the new image.** One migration per schema (`20261028160000_add_agent_definition_type`) adds `AGENT_DEFINITION` to the `TemplateType` enum. It is additive and changes nothing else, but Postgres cannot drop an enum value, so only a backup takes you back to 3.0.0.

**2. Files the web wizard and `lynxp wizard` write now.**
- **Several tools give one `AGENTS.md`.** A tool that reads `AGENTS.md` gets no file of its own. `CLAUDE.md` and `GEMINI.md` become the one-line pointer `@AGENTS.md`. Copilot, Trae, Tabnine and Firebase Studio cannot reach `AGENTS.md`, so they keep a full copy. Picking Claude Code or Gemini CLI alone also writes `AGENTS.md`. To keep a full file per tool, use `--no-pointers` in the CLI or turn pointers off on the web.
- **Antigravity, Junie, Kilo Code, Goose, Warp and OpenHands** now get `AGENTS.md` instead of their own file.
- **Windsurf is now Devin Desktop** and writes `.devin/rules/project.md` with `trigger: always_on`, not `.windsurfrules`. The old paths still work in the tool.
- **Cline** writes `.clinerules/project.md`, or `.cline/rules/project.md` when a legacy `.clinerules` file is already there.
- **Aider** gets `AGENTS.md` plus a `.aider.conf.yml` with `read: [AGENTS.md]`, not `CONVENTIONS.md`. The CLI adds `AGENTS.md` to an existing `.aider.conf.yml` and keeps the rest. Cloud Sync saves `AGENTS.md`, never the config. `lynxp convert <file> aider` no longer writes a file.
- **Tabnine** writes Markdown guidelines to `.tabnine/guidelines/project.md` instead of `.tabnine.yaml`. **Trae** rules get `alwaysApply: true`.
- Regenerate and commit the new files, then delete the old copies you no longer want.

**3. Pulled skills land in two folders.** `lynxp pull` and the web download write a skill to `.agents/skills/<name>/SKILL.md` (only the Agent Skills fields) and `.claude/skills/<name>/SKILL.md` (as written). A skill with no stored path used to pull to `.claude/skills` only. Kiro and Firebender get a copy only when picked or when their folder is already in the project. A local copy that differs is kept unless you pass `--yes`.

**4. Retired platforms: Continue, Sourcegraph Cody, Supermaven, CodeGPT and Void.** They are gone from the wizard, the CLI and the blueprint pickers. Their ids still work and generate `AGENTS.md`, and `devin` resolves to Devin Desktop. Their blueprint types stay in the database, so stored blueprints still load and download as they are.

**5. API changes.**
- **`PUT /api/auth/device` is removed.** Nothing called it. `POST /api/auth/device` stays.
- **Saving a skill with an invalid name returns 400**, on the web API and the v1 API, so on `lynxp push` too. A name is 1 to 64 characters of `a-z`, `0-9` and `-`, with no hyphen at either end, no `--`, and equal to its folder. A skill with no name still saves.
- **`lynxp convert` refuses an MCP config with no known servers key** (`mcpServers`, `servers`, `mcp`, `context_servers`, `mcp_servers`). `lynxp pull` writes such content as it is.
- **`GET /api/blueprints/[id]` returns `repositoryPath`** when the blueprint has one, the path it was pushed from.

**6. Pointer files and the token-mode sync header.**
- `lynxp push` refuses a file whose whole body is `@AGENTS.md` (`--force` overrides) and leaves it out of `--all`. `lynxp sync` never pushes it over the cloud rules. `.aider.conf.yml` is never pushed or synced, since it can hold API keys.
- A Cloud Sync header written in token mode now runs `lynxp pull <id> --yes` and `lynxp push <file>` with `LYNXPROMPT_TOKEN` and `LYNXPROMPT_API_URL` set, instead of curl and jq. Both sync modes now need the CLI installed. Headers already in your files keep working until you regenerate them.

### Added
- **OpenAI Codex** as a platform, writing `AGENTS.md`.
- **Subagents** as the `AGENT_DEFINITION` blueprint type. They go to `.claude/agents/<name>.md` and `.agents/agents/<name>.md`, plus `.github/agents/<name>.agent.md` for Copilot and `.codex/agents/<name>.toml` for Codex when picked. `lynxp push` also finds subagents in the Cursor, Gemini, OpenCode, Kiro, Junie, Factory, Qwen, Augment, Trae, Kilo, Cline and Devin folders. The web create and edit pages offer the Subagent type.
- **MCP configs for 24 targets**, up from four. These include settings files (`.gemini/settings.json`, `.qwen/settings.json`, `.zed/settings.json`, `.amp/settings.json`, `opencode.json`, `kilo.jsonc` and more) and TOML for Codex (`.codex/config.toml`) and Mistral Vibe (`.vibe/config.toml`). `lynxp convert`, `pull` and `sync` merge only the MCP part into a settings file and keep every other key, and `push` uploads only the servers. The web download gives the MCP part and explains how to merge it.
- **Command targets** for Gemini CLI (TOML), Kiro, Junie, Augment, Trae, Kilo Code, Cline workflows, Roo, Crush, Firebender, Factory, Qwen Code and Pi.
- **`lynxp convert <file> <target>`** writes one copy of a skill or subagent for another tool, for example `codex-agent`, `copilot-agent` or `kiro-skill`.
- **A docs page for skills and subagents** at `/docs/blueprints/skills-and-subagents`.

### Changed
- **`lynxp push` and `lynxp check` find every rules file a tool reads**, from the platform table: `.claude/rules/`, `.github/instructions/`, `.devin/rules/`, `.junie/`, `.agents/rules/`, `QWEN.md`, a legacy `.cursorrules` and the old Windsurf paths. They skip `CLAUDE.local.md`, `AGENTS.local.md` and `AGENTS.override.md`. `lynxp check` does not warn about a pointer file.
- **`lynxp push` reads every agent's skills folder.** Pushing a copy whose sibling is already linked is refused with a pointer to the linked file, and `push --all` pushes each skill or subagent once.
- **The CLI wizard stores the synced file's path** on the blueprint it creates, so `lynxp pull` writes a synced Cursor or Claude file back to its own path instead of `AGENTS.md`.
- **The web wizard toggle reads "Sign in with lynxp login"**, and the CLI wizard asks whether `lynxp login` is possible.
- **Docs** show where each agent reads its rules, list 26 rules platforms and 18 with commands, and say Devin Desktop instead of Windsurf.

### Removed
- **`PUT /api/auth/device`.**
- **The passkey `CredentialsProvider`**, which could never sign anyone in, and the JWT callbacks that existed only for it. Passkeys keep working as the second factor.
- **`.windsurf/mcp_config.json`** as an MCP target. No tool reads it.
- **Unused `cli/src/utils/agents.ts` and `agent-detector.ts`.**

### Fixed
- **`npm ci` works again**: `package-lock.json` lacked eight packages npm 10 needs. The app CI now runs `npm ci` on Node 26, the image's Node.

## [3.0.0] - 2026-10-28

3.0.0 is the first release where the web app and the CLI share one version: the tag `v3.0.0`, the image `drumsergio/lynxprompt:3.0.0`, `lynxprompt@3.0.0` on npm, and the Homebrew, Chocolatey, Snap and AUR packages. It collects the changes released step by step on 2026-10-28 as app 2.1.45 to 2.1.50 and CLI 2.1.38 to 2.1.42, most of them fixes from a full audit of the code, plus what followed. Those releases stay published.

### Upgrade guide

This guide is for an instance or a CLI on app 2.1.44 or CLI 2.1.37 or earlier. Act in this order.

If you already run app 2.1.45 to 2.1.50, the guide still applies from your version on. Migrations that already ran are skipped.

**1. Back up every database before you start the new image.**
- The image now applies reviewed migrations with `prisma migrate deploy` instead of `prisma db push`. On the first start, a database an earlier release built with `db push` is brought to the current schema once from the frozen `0_init` baseline, without `--accept-data-loss`, and recorded as migrated. If that step would lose data, startup stops and nothing is changed.
- Migrations drop `User.subscriptionPlan`, the `SubscriptionPlan` enum, and `userPlan` on support posts and comments. Their values were only FREE or TEAMS and nothing read them, but the drop cannot be undone without a backup.
- A migration recounts blueprint download and favorite counts from the rows that record them, and deletes favorite rows whose type is neither `system` nor `user`. Counts inflated by page views before 2.1.45 go down, and the old numbers cannot be restored without a backup.
- Other migrations add the `AGENT_SKILL` and `MCP_CONFIG` blueprint types and clear the team id of private blueprints (see Fixed).

**2. Set the required configuration.**
- **SSO needs a verified domain.** A team's IdP now signs in only addresses on a domain the team verified with a TXT record at `_lynxprompt-sso.<domain>`. Existing SSO configurations stop signing anyone in until an admin adds the record and presses Verify.
- **`SSO_ENCRYPTION_KEY`** (64 hex characters) is required to save an SSO configuration. `SSO_ALLOW_PRIVATE_IDP=true` lets an IdP live on a private address or plain http, for trusted instances only.
- **`TRUSTED_PROXY`** says which client address to use for rate limits: the number of reverse proxies in front of the app (default 1), or `cloudflare` to read `CF-Connecting-IP`. Use `cloudflare` only when the app cannot be reached except through Cloudflare.
- **`NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `NEXT_PUBLIC_UMAMI_WEBSITE_ID`** are read at runtime, not baked into the image. Set them in the container's environment.
- **`AI_MODEL` must name a model in the price table** (`src/lib/ai-pricing.ts`). The default is now `claude-haiku-5-5`, since the old default is retired. With a model that has no price row, the AI route answers 503 ("AI service not configured") and logs which model is missing, without calling the model or touching the budget.
- **Federation is off by default.** A new or upgraded instance no longer registers with the public registry or serves the federation endpoints unless `ENABLE_FEDERATION=true`. Set it to stay listed. With it on, an `APP_URL` the registry cannot reach (http, localhost, an IP address or a port) is skipped with a warning.
- **The blog and the support forum are off by default, and their databases are only migrated while their feature is on.** With `ENABLE_BLOG` or `ENABLE_SUPPORT_FORUM` off, the image does not create or migrate that database, `/api/blog`, `/api/blog/[slug]` and `/api/upload/blog` answer 404, and the support API answers 404. A database left from earlier releases keeps its rows; turning the flag on migrates it from where it stopped. A default self-host runs on two databases.
- **Content Security Policy**: `script-src` no longer allows `'unsafe-inline'`; the app sends a fresh nonce per request. A reverse proxy that sets its own `Content-Security-Policy` must let the app's header through, or its policy blocks the app's scripts.
- **`docker-compose.selfhost.yml` now loads `.env` into the app**, so settings such as `ENABLE_AI=true` or `ENABLE_SSO=true` written there reach it. Before, they were silently dropped. The explicit environment block still wins, and the app is pinned to `PORT=3000` and `HOSTNAME=0.0.0.0`, so `PORT` in `.env` only moves the published host port. `SMTP_FROM_NAME` and `PLATFORM_OWNER_EMAIL` did nothing and are gone from the chart, the compose files and env.example; values files that still set `smtp.fromName` or `app.platformOwnerEmail` render without them.
- **Helm**: chart 0.1.3 and later give each of the four Prisma schemas its own database (`<name>`, `<name>_users`, `<name>_blog`, `<name>_support`); earlier charts pointed all four at one, so every start dropped the other schemas' tables and sign-in failed. Chart 0.1.4 and later mount the uploads volume at `/data/uploads`, where the app writes; earlier charts mounted `/app/public/uploads`, so uploads never reached the volume.

**3. Behaviour users will notice.**
- **Passkey users must prove the passkey before private reads and any write.** A session that signed in with a magic link or OAuth but has not passed the passkey step gets 403 with `passkeyRequired: true` on every write and on private reads (private blueprints, API tokens, team SSO settings, drafts, profile). Public pages show what a signed-out visitor sees. In the browser, a refused write sends the user to the passkey step and back to the same page; the wizard keeps its unsaved answers. The private team page, admin and blog admin sit behind the passkey guard. Accounts without passkeys see no change.
- **Passkey "trust this device"** no longer skips the passkey prompt.
- **SSO accepts OpenID Connect only.** A SAML or LDAP configuration saved earlier never signed anyone in; it is now refused at sign-in with a 400, and the settings endpoint no longer returns its fields. Replace it with OpenID Connect.
- **`/api/v1/user` and the CLI login poll no longer return `plan`.**
- **Magic links are limited to three per address every 10 minutes.** The fourth request is refused, and the sign-in page says to wait.
- **MCP configs are checked for secrets at every visibility.** A team or private push of an MCP config holding a key asks for confirmation, like a public one. `--allow-sensitive` pushes it anyway; under `-y` it is refused.

**4. Update the CLI** with `npm i -g lynxprompt`, `brew upgrade GeiserX/lynxprompt/lynxprompt`, `snap refresh lynxprompt` or your AUR helper. The Snap and AUR packages were stuck at 2.1.1 and now follow every release.
- **File paths follow the web download.** `lynxp` writes Zed rules to `.rules`, Firebase Studio to `.idx/airules.md`, Roo Code and Kilo Code to `.md` files, Aider to `CONVENTIONS.md`, OpenCode to `AGENTS.md`, Firebender to `.firebender/rules/project.mdc` and Copilot prompts to `.github/prompts/*.prompt.md`. `lynxp push` still recognises the old paths; pull again to get the files where the tools read them.
- **`lynxp wizard` writes the same content as the web wizard**, because both now use one shared generator. Expect different sections and wording in regenerated files. Continue, Cody, Tabnine, Supermaven, CodeGPT and Void get real configs instead of skeletons (Continue now gets `systemMessage`, which it reads, instead of `customInstructions`). The user's email is no longer written into rules files, and the signed-in profile is used only when the user chose to include it.
- **`lynxp wizard` writes CLAUDE.md and GEMINI.md as `@AGENTS.md`** when it also writes AGENTS.md, so the rules live in one file. `--no-pointers` keeps full copies.
- **Logins are kept per instance.** Switching servers with `set-url` keeps the other logins, `lynxp logout` revokes only the current server's token, and `config reset-url` goes back to `https://lynxprompt.com`. Downgrading to an older CLI asks for a new login.
- **`lynxp check --ci` fails on hidden Unicode** in rule files (zero-width characters, bidi overrides and isolates, tag characters, variation selectors). A lone direction mark (LRM, RLM, ALM) next to text, usual in right-to-left files, is only a warning; marks inside a run of other hidden characters are errors. A pipeline that passed before can fail until the characters are removed.
- **`lynxp convert` writes the same file as the web download** for every Markdown tool. JSON and YAML configs are refused as a source or a target; `lynxp wizard` generates those.
- **A file tracked by an older CLI can get one conflict on its first push**, from the checksum fix. `lynxp pull` or `--force` clears it.
- **Logins from lynxp before 2.1.37 are refused from 2027-01-01.** Those CLIs log in without a code challenge. Until then the login works and the response carries a `deprecation` field; from that date it answers 400 with "This version of lynxp is too old to log in. Update lynxp ...".

### Added
- **One version and one release for the app and the CLI**: one tag `vX.Y.Z`, one GitHub release marked Latest with this file's section as notes and install lines for every channel, and one dispatch that publishes the image and every CLI channel. A manual release run takes a `patch`, `minor` or `major` bump and a `dry_run`. Merges close together collapse into at most two releases, and publishes run one at a time in order.
- **Account deletion in Settings** (Security, Delete account). It removes the account and what it owns, anonymizes the user's forum posts and blog posts, and refuses while the user is the only admin of a team with other members.
- **Agent Skills and MCP configs** as blueprint types. `lynxp push` and `pull` know the skills folders and MCP config files of the main tools, and `lynxp convert .mcp.json vscode-mcp` (or `cursor-mcp`, `claude-mcp`, `kiro-mcp`) rewrites the servers for another tool.
- **One download for several tools**: the wizard's "Several Tools (.zip)" button puts each file at its real path.
- **Devin**: rules go to `.devin/rules/project.md` with `trigger: always_on`.
- **Deleting an old blueprint version**, so a secret removed in a later edit can leave the history. Owners only; the current version stays.
- **`lynxp sync`** keeps tracked files current in one command: it pulls cloud changes, pushes local ones, and writes `<file>.remote` on a conflict without touching either side. `--dry-run` previews.
- **`lynxp pull --vars VAR=value,...`** fills blueprint variables the way the web download does, and `sync`, `diff` and `push` keep using the values.
- **`lynxp pull` of a hierarchy in one request**, and several ids in one command (`lynxp pull bp_a bp_b ha_c`).
- **`--json`** on `lynxp check`, `list`, `search` and `whoami`.
- **`lynxp config set-url` and `reset-url` check the saved login** on the new instance (10 second timeout) and say whether it works, was refused, or could not be checked. With no saved login they make no request.
- **ETag and 304** on `GET /api/v1/blueprints/[id]`, so a client can skip downloading an unchanged blueprint.
- **arm64 image**: the image is built natively for linux/amd64 and linux/arm64, with an SBOM, build provenance and a cosign signature.
- **Snap and AUR packages are built on every release** again (Snap on amd64 and arm64), installed and checked with `lynxprompt --version` before upload. The AUR PKGBUILD now lives in the repo under AGPL-3.0-or-later. The snap keeps its config in its own data directory, so a machine that exports `XDG_CONFIG_HOME` no longer makes it fail with EACCES.

### Changed
- **Team pages** show each member's last-seen date and how many seats are taken, and no longer promise paid-plan features.
- **Generated files, web and CLI**: languages, frameworks and databases are written by name (TypeScript, Next.js, PostgreSQL) instead of their ids, and answer ids a label table does not list get the wizard's own label. Zed, Warp, Junie, OpenHands and Crush files carry the tool's name instead of "Claude Code Instructions", and Cline and Goose files are no longer titled "Windsurf AI Rules". A developer background without a skill level is written.
- **The Cloud Sync header** has one implementation, the web wizard's. It names the file in `lynxp link/push/pull/diff`, points at the CLI's server when that is not lynxprompt.com, and is written whenever a blueprint id is passed.
- **The self-host compose file and the Helm chart (0.1.6)** run app 2.1.50; the pins pull request that follows each release moves them to the new version.
- **Docs**: `docs/configuration.md` and the self-hosting page list every variable the server reads, including `SSO_ENCRYPTION_KEY`, `TRUSTED_PROXY`, `UPLOAD_DIR`, `DB_SSL` and the Turnstile and Umami keys.

### Removed
- **SAML and LDAP** from the team SSO settings. Neither ever had a sign-in flow.
- **Billing plan leftovers**: the plan no longer travels through sessions, tokens, the wizard or the support forum, and the "Free" badge is gone.
- **The CLI's own rules generator** (about 1,200 lines), replaced by the shared one. Its generic per-language style tips and "Generated by ... CLI" footer are gone.
- **Dead generator code and CLI docs** for `lynxp agents` and `lynxp import --link`, which do not exist.

### Security
- **SSO account takeover**: a team's IdP could sign in as any existing account by asserting its email. Sign-in now needs a verified domain, `javascript:` and other non-http URLs are refused in the SSO settings, and the server no longer calls IdP token or userinfo URLs on private addresses.
- **Passkey second factor**: it was enforced only by a page guard and a few routes, so a magic link or OAuth login alone could read private data and change blueprints, teams and settings through the API. The server now enforces it on private reads, on every write, before minting API tokens and before managing passkeys.
- **API token scopes**: read-only tokens can no longer write blueprints or use the AI editor.
- **CLI login**: the CLI proves it started the login with a PKCE-style verifier, so someone who sees the login URL cannot collect the token. Tokens are stored with mode 0600 and bound to the server they were issued for, and `lynxp logout` revokes them.
- **Rate limits and captcha**: forged `X-Forwarded-For` headers no longer give a fresh rate-limit bucket, the magic-link form checks Turnstile, the magic-link limit stops anyone flooding one address with links while Turnstile is off, and a slow regular expression in the sensitive-data check is gone.
- **Injected scripts**: removing `'unsafe-inline'` from `script-src` stops injected inline scripts and `javascript:` URLs from running.
- **Blueprint routes**: hierarchy and parent ids must belong to the caller, private blueprints are no longer counted or listed through download and v1 routes, and bad paging values no longer cause 500s. A blueprint switched from team to private through the API stayed readable by its old team through download, stats and version history; one read rule now covers every route, and a private blueprint is never shared.
- **Support forum and privacy**: stored IP hashes are an HMAC keyed with `NEXTAUTH_SECRET` instead of a plain sha256 anyone can reverse.
- **The image no longer trusts the compromised eMudhra intermediates**: it upgrades Alpine's CA bundle to 20261020-r0 and runs Node with `--use-openssl-ca`, because Node's built-in roots still accept certificates issued through the eight eMudhra intermediates whose keys leaked. Outgoing HTTPS and SMTP (GitHub, Google sign-in, Turnstile, mail) verify against the patched system bundle.

### Fixed
- **AI editor**: the budget counted every call at old Haiku rates, about 2.5 times the real spend of the default model, so users hit their limit at roughly 40% of it. Each model is now priced from one table; the cap is unchanged. The budget resets every month instead of stopping after the first 30 days, parallel requests cannot overspend it, and the editor is reachable from the blueprint pages.
- **Final newlines survive push and pull**: the v1 routes trimmed content before storing it, so every pulled file lost its final newline. They store it as sent; a push that differs only in leading or trailing whitespace updates the row without a new version. `lynxp pull` and `sync` end files with exactly one newline, and `lynxp diff` no longer shows a final newline as an added line. A file at the line limit that ends with a newline is accepted.
- **Valid YAML from the CLI**: a project name with quotes or colons made `lynxp wizard` write `.mdc` and `.tabnine.yaml` files the tools could not parse, so they ignored the rules.
- **Private blueprints lose their old team link**: before 2.1.47, making a blueprint private through the v1 API kept its team id. The read rule already ignored it; a data-only migration now clears it.
- **Blueprint types**: the web and the v1 API store the same type for the names older CLIs and web clients send, editing a blueprint on the web keeps its type, and the web editor checks the line cap.
- **Blueprint edits and CLI sync**: every write stores the content checksum, and `lynxp push` no longer reports a conflict, or overwrites edits, because of a checksum mismatch.
- **`lynxp pull` and `push` through the v1 API** follow the same read, visibility and sensitive-data rules as the web.
- **CLI behaviour**: `convert`, `push` and `pull` handle Trae, Amazon Q, Augment, Kiro and legacy `.cursorrules` files, and terminal output escapes control characters from the server.
- **Teams**: invitations are emailed to the invitee, admins can manage members and seats, and an invited address can sign in when registration is off.
- **Wizard**: every answer reaches the generated file, drafts save from the last step too, and downloads use the file name and format each AI tool reads.
- **Support forum categories on a fresh install**: the default categories are seeded on every start. In 2.1.45 the seed failed because the image lacked `@prisma/adapter-pg`, so a new instance's forum could not take posts.
- **Last login**: accounts record `lastLoginAt` on every sign-in.
- **Health check**: `/api/health` checks both databases and returns 503 when one is down; `/api/health/live` answers without touching a database.
- **Privacy policy**: it says accounts are deleted from Settings at once, lists what deletion removes and what stays without your identity, and names Gravatar, which receives an MD5 hash of the email of an account with no profile picture. The security page no longer says deletion requests take 30 days.
- **Homebrew**: the formula's sha256 is the hash of the real npm tarball (2.1.36 shipped the hash of npm's 404 page), and the CLI is built from its release tag.
- **Release pipeline**: a release waits for the full CI and an image build on both platforms, image signing retries its check when the registry lists the signature late, the snap build waits until npm serves the new version, and the self-host pins pull request approves its own held CI runs. Each push to main runs the CI suite once, and pull requests start fewer jobs.

## [2.1.40] - 2026-10-10

### Fixed
- **Sign-in over plain http**: the image always named its auth cookies `__Secure-`/`__Host-` and marked them Secure, which browsers refuse on an `http://` address, `localhost` included. On an instance opened over http the sign-in page said the mail was on its way, but no mail was sent and nobody could sign in. Cookie names and the Secure flag now follow whether `NEXTAUTH_URL` (or `APP_URL`) starts with `https://`; an https instance keeps the same cookies, so nobody is signed out.
- **`SUPERADMIN_EMAIL` on the first sign-in**: the promotion ran before the account existed, so the address only became superadmin on its second sign-in. The new account is now created as superadmin.
- **Uploads**: the image now creates `/data/uploads` owned by the app user (uid 1001). Before, avatar, team logo and blog image uploads failed with a permission error, and a named volume mounted there started out owned by root.

## [2.1.38] - 2026-10-09

App 2.1.38 and CLI 2.1.35.

### Security
- **Repository detection no longer reaches internal hosts**: the wizard's "detect from repository" endpoint matched hosts as substrings of the whole URL, so a URL such as `https://10.0.0.5:8443/gitlab.com/x` was treated as GitLab and the server called the internal address. Hosts are now compared on the parsed hostname, web detection only queries gitlab.com, GitHub owner and repository names are validated and URL-encoded, and the GitHub URL pattern is anchored so long input cannot make it slow. The CLI classifies hosts by hostname the same way.
- **Federation heartbeat calls the registered domain**: the heartbeat built its outgoing request from the domain in the request body. It now uses the domain stored on the registered instance.
- **Read-only CI token**: the CLI tests and Docker Hub description workflows now run with `contents: read`.

### Fixed
- **CLI `convert` to Aider**: backslashes are escaped, so a rule holding a Windows path or ending in a backslash no longer produces a `.aider.conf.yml` that fails to parse.

## [2.0.0] - February 2026

### BREAKING CHANGES
- **Self-hostable platform**: LynxPrompt is now a self-hostable platform. Companies can deploy on their own infrastructure.
- **Subscription tiers removed**: All features are available to all users. No more Free/Pro/Max/Teams tiers.
- **GlitchTip removed**: Error tracking is now optional via generic `SENTRY_DSN` env var.
- **ClickHouse removed**: Analytics engine fully removed from the stack.
- **Database consolidation**: Default deployment uses a single PostgreSQL database.

### Added
- **Feature flags system**: All features configurable via environment variables (`ENABLE_AI`, `ENABLE_BLOG`, `ENABLE_STRIPE`, etc.).
- **Self-hosting docker-compose**: New `docker-compose.selfhost.yml` for minimal 1-Postgres deployment.
- **Custom branding**: `APP_NAME`, `APP_URL`, `APP_LOGO_URL` env vars for white-labeling.
- **Dynamic CSP headers**: Content-Security-Policy built from enabled services at startup.
- **Auto-migration on startup**: `entrypoint.sh` runs Prisma migrations automatically.
- **FeatureFlagsProvider**: Client-side React context for feature flag access.
- **Self-hosting documentation**: Comprehensive `/docs/self-hosting` guide with env var reference.
- **Health check enhancement**: `/api/health` now checks database connectivity.
- **Configurable auth**: Toggle GitHub/Google OAuth, Email, Passkeys, SSO, Turnstile, and user registration independently.
- **Configurable AI**: `ENABLE_AI`, `AI_MODEL` env vars control AI feature availability.
- **Configurable content modules**: Blog and support forum toggled via env vars (default off).
- **Registration control**: `ENABLE_USER_REGISTRATION=false` for invite-only instances.

### Changed
- **Stripe is optional**: Marketplace payments controlled by `ENABLE_STRIPE`. When enabled, platform commission routes through LynxPrompt's Stripe by default.
- **SSO promoted to first-class**: No longer gated behind Teams subscription.
- **Team management simplified**: Billing removed, kept as organizational grouping.
- **Sentry is optional**: Only initializes when DSN is configured.
- **Umami script URL configurable**: `UMAMI_SCRIPT_URL` env var replaces hardcoded URL.
- **CLI simplified**: Removed plan display from `whoami` and `wizard`.
- **README rewritten**: Self-hostable platform positioning with deployment guide.

### Removed
- **Pricing page**: `/pricing` route deleted.
- **Subscription billing**: Stripe subscription checkout, webhooks for subscriptions, plan change API.
- **TeamBillingRecord model**: Schema and all references removed.
- **Upgrade CTAs**: All "Upgrade to Teams" prompts removed from UI, CLI, and docs.
- **GlitchTip infrastructure**: Containers, Caddy entry, DNS record deleted.
- **ClickHouse**: All analytics code, env vars, docker-compose service removed.
- **Percona pg_tde**: Replaced with standard PostgreSQL in dev docker-compose.

---

## [1.6.0] - February 2026

### Added
- **MCP Servers config**: New wizard field (CLI + WebUI) to list MCP servers the developer uses. Generated output tells the AI to use them when relevant.
- **Workaround behavior toggle**: New toggle to control whether the AI should attempt creative workarounds when stuck, or stop and ask.
- **Infrastructure questions**: Conditional wizard questions for SSH server access (key path) and manual deployment method (Portainer, Docker Compose, Kubernetes, bare metal).
- **Burke Holland-inspired AI rules**: New behavior options — "Code for LLMs", "Self-Improving Config", "Always Verify Work", "Terminal Management", "Check Docs First".
- **Paid template variable preview**: Locked paid templates now show their customizable variables (name + default) so users can see what they'll get before purchasing.
- **Socialify banner**: Added dynamic Socialify image to README for better GitHub social previews.
- **XCTest support**: Now available in test frameworks (via shared package import).

### Changed
- **Persona wording**: Generated output now uses "Developer background: X. Adapt your suggestions..." instead of "I am X" or "You are X" — properly tells the AI about the developer's expertise without roleplaying.
- **CLI wizard refactored**: Languages, frameworks, databases, and test frameworks now imported from the shared package instead of being hardcoded in the CLI.
- **CLI agent sessions hint**: Improved explanation for the "multiple AI agent sessions" wizard question.

### Removed
- **ClickHouse references**: Cleaned up remaining ClickHouse mentions from ROADMAP.md documentation.

---

## [1.3.0] - January 2026

### Added
- **AI Agent Commands Support**: Store and manage AI IDE slash commands (like `/deploy`, `/test`)
  - New blueprint types: `CURSOR_COMMAND` and `CLAUDE_COMMAND`
  - CLI: `lynxp import` now detects command files in `.cursor/commands/` and `.claude/commands/`
  - CLI: `lynxp push` automatically infers command type from file path
  - WebUI: Command type selection in blueprint creation with visual badges
  - WebUI: Export commands to different IDEs (Cursor ↔ Claude Code)
  - Commands support variable defaults like regular blueprints
- **Command detection in CLI**: Automatic scanning of common command directories
- **Command badges**: Visual indicators throughout the UI to distinguish commands from rules

### Changed
- Blueprint type selector now has grouped options (AI Rules vs AI Commands)
- Import command output now shows discovered commands alongside config files
- Download modal shows command-specific export options with target directory hints

---

## [1.2.0] - January 2026

### Added
- **Hierarchy as First-Class Entity**: Hierarchies now have their own identity (`ha_xxx` IDs)
  - `GET/POST /api/v1/hierarchies` endpoints
  - `GET/DELETE /api/v1/hierarchies/{id}` with full tree structure
  - CLI: `lynxp hierarchies` to list all hierarchies
  - CLI: `lynxp pull ha_xxx` downloads entire hierarchy with directory structure
- **Optimistic Locking**: Prevent accidental overwrites when collaborating
  - `content_checksum` field on blueprints
  - `expected_checksum` parameter on PUT requests
  - 409 Conflict response when checksum mismatch
  - CLI: `--force` flag to override conflict detection
- Complete docs page rewrite for hierarchy feature

### Changed
- Hierarchies are now stored in a dedicated `Hierarchy` table
- Dashboard shows hierarchies with `ha_` IDs and names
- Removed `repositoryRoot` field from UserTemplate (now on Hierarchy model)
- API responses include `hierarchy_id` instead of `repository_root`

---

## [1.1.0] - January 2026

### Added
- **Monorepo Hierarchy Support**: AGENTS.md files can now be organized in hierarchical structures
  - Parent-child relationships between blueprints
  - Repository path tracking for monorepo organization
  - CLI auto-detects hierarchy when pushing from subdirectories
  - Dashboard shows grouped hierarchical blueprints with expandable tree view
  - Web UI supports manual hierarchy configuration for AGENTS_MD blueprints
- Documentation page for monorepo hierarchy feature (`/docs/blueprints/hierarchy`)

### Changed
- Dashboard API now returns `hierarchicalBlueprints` grouped by repository
- Blueprint create/update APIs accept `parentId`, `repositoryPath`, `repositoryRoot` fields
- CLI push command detects git repository root and calculates relative paths

---

## [1.0.0] - January 2026

### BREAKING CHANGES
- **Pricing Model Simplified**: Removed Pro and Max subscription tiers
  - All individual users now get full wizard access (previously Pro/Max only)
  - AI features (editing, wizard assistant) restricted to Teams tier only
  - Legacy Pro/Max users automatically migrated to Users tier

### Added
- Full wizard access for all Users (formerly "Free" tier)
- All platforms support for Users (Cursor, Claude, Windsurf, etc.)
- API access for blueprint management for all Users
- Database migration script: `prisma/migrations/migrate-pro-max-to-users.ts`

### Changed
- Renamed "Free" tier to "Users" throughout the application
- Pricing page now shows only Users vs Teams comparison
- Updated all documentation to reflect new pricing model
- CLI wizard now gives full access to all users (AI restricted to Teams)
- Settings page shows simplified upgrade options

### Removed
- Pro tier ($12/month)
- Max tier ($20/month)
- Pro/Max badges from wizard steps
- Tier-based wizard step restrictions (all steps now accessible)

### Migration Notes
For database administrators:
```bash
# Run the migration script to convert Pro/Max users to Users tier
npx tsx prisma/migrations/migrate-pro-max-to-users.ts
```

---

## [0.23.x] - December 2025

### Changed
- Repository reorganized for public release
- Moved internal tooling to `tooling/` directory
- Added GitHub Actions workflows for CI/CD
- Added comprehensive documentation (SECURITY.md, RELEASING.md)

---

## [0.21.x] - December 2025

### Added
- Blueprint versioning system
- Teams pricing tier with per-seat billing
- API support for blueprint management
- Wizard drafts auto-save functionality
- Device 2FA authentication
- Infinite scroll for blueprint listings
- Annual billing option (10% discount)

### Changed
- Improved API sync UI and toggle styling
- Enhanced wizard UI and user experience
- Updated homepage tagline

### Fixed
- Enum queries in admin stats API
- Team blueprint access and discounts
- Gravatar fallback for blog author images

### Security
- Rate limiting increased to 5000 requests/minute
- Nice 429 error page for rate limited users

---

## [0.18.x - 0.20.x] - December 2025

### Added
- Contact page with working email form
- Support forum for bug reports and feature requests
- Blog with admin panel
- Team logo upload and display
- Traffic preparation features (503 fallback page)

### Changed
- Docker build optimizations (BuildKit cache, npm ci, parallel Prisma)
- Next.js build optimizations (optimizePackageImports)

### Fixed
- Team billing logic for seat changes
- Stripe checkout flow for team creation
- EU consent requirements for subscription upgrades

### Security
- AGENTS.md removed from version control
- Cloudflare configuration for DDoS protection

---

## [0.15.x - 0.17.x] - November 2025

### Added
- Multi-database architecture (app, users, blog, support)
- ClickHouse analytics integration
- Passkey (WebAuthn) authentication
- Magic link authentication
- Stripe integration for payments
- Subscription management (Free, Pro, Max, Teams)

### Changed
- Migrated from single database to multi-database setup
- Enhanced error tracking with GlitchTip

---

## [0.1.x - 0.14.x] - Earlier 2025

### Added
- Initial wizard for generating AI IDE configuration files
- Support for multiple AI agents (Cursor, Copilot, Claude, etc.)
- User authentication via GitHub and Google OAuth
- Template marketplace foundation
- Blueprint creation and sharing

---

*For detailed commit history, see the [GitHub commits](https://github.com/GeiserX/LynxPrompt/commits/main).*







