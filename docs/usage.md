# Usage

## The web app

- **First page** (`/`) and **New** (`/new`): drop a folder with one skill or many, a zip, or a single file such as `AGENTS.md`. The browser sorts the files and shows what it would save. Files that the system, git or a package manager made are left out, and the page names them. You can do this before you sign in.
- **Library** (`/library`): all your items, with a search. Select several to move them into another collection.

![The library with skills, instructions, an agent and an MCP configuration in two collections](images/screenshots/library.png)

- **Item**: the files, the command that installs them, and a list of the scripts, hooks, commands and hidden characters in them. Every save makes a version. **History** restores an old one, and **Compare** shows what changed between two.

![A skill with its install command, its file tree and a preview of SKILL.md](images/screenshots/item.png)

- **Editor**: add, rename and delete files, mark one as executable, and preview Markdown. A draft stays in your browser until you save. Each tab has its own draft, and every draft goes when you sign out. When somebody saved a newer version in the meantime, you choose for each file that both of you changed which side to keep, and the page names the files that it joined without a question.
- **Collection**: private at first. A **read link** lets somebody without an account read and install one collection, until it ends or you revoke it. **Publish** opens the collection to everyone, after you have looked at its files. Read links go on working when you make the collection private again. An admin has to allow publishing for your account.
- **Settings** (`/settings`): tokens for programs, the export of everything you have, and the deletion of the account.
- **Admin** (`/admin`): who may publish, and whether new people can make an account. An admin sees no name and no content of an item.

## The CLI

The CLI tool mirrors the web platform and works against any LynxPrompt instance. By default it connects to `lynxprompt.com`, but you can point it to any self-hosted deployment.

```bash
# Install
npm install -g lynxprompt

# (Optional) Point to a self-hosted instance — two ways:
lynxp config set-url https://lynxprompt.your-company.com
# or: export LYNXPROMPT_API_URL=https://lynxprompt.your-company.com

# Authenticate (opens browser on the configured instance)
lynxp login

# Generate AI config files interactively
lynxp wizard

# Pull a blueprint
lynxp pull bp_abc123

# Push local configs
lynxp push

# View current CLI configuration
lynxp config
```

The API URL is stored in the CLI config file (see `lynxp config path`). The `LYNXPROMPT_API_URL` environment variable takes precedence if set.

Also available via Homebrew (`brew install GeiserX/lynxprompt/lynxprompt`) and Chocolatey (`choco install lynxprompt`).

A recording of `lynxp wizard`, `check`, `push`, `diff` and `analyze` against the hosted instance:
[demo.gif](images/demo.gif) (6.5 MB). The full command reference is in the
[product manual](https://lynxprompt.com/docs/cli).

## VS Code extension

Prefer managing configs without leaving the editor? LynxPrompt also has an official VS Code extension. The extension is
[`LynxPrompt.lynxprompt` on the Marketplace](https://marketplace.visualstudio.com/items?itemName=LynxPrompt.lynxprompt);
source in [lynxprompt-vscode](https://github.com/GeiserX/lynxprompt-vscode).

From inside VS Code you can:

- Browse your cloud blueprints and local AI config files in a dedicated sidebar
- Pull `AGENTS.md`, `CLAUDE.md`, `.cursor/rules/`, and more into the correct workspace paths
- Diff local files against their cloud versions with the built-in editor
- Push updates back to LynxPrompt without leaving VS Code

Install it from the Marketplace or run `ext install LynxPrompt.lynxprompt`.

## The API

Create a token in Settings > API Tokens (`/settings?tab=api-tokens`); tokens have a role (full or read-only
blueprint access, profile access) and an expiry. Send it as `Authorization: Bearer <token>` to `/api/v1/`:
`GET` and `POST /api/v1/blueprints`, `/api/v1/hierarchies`, `/api/v1/user`. The API reference in the
[product manual](https://lynxprompt.com/docs/api) lists every field.
