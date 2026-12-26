# Usage

An item is one skill, one file with instructions such as `AGENTS.md`, one agent or one MCP configuration. Every save makes a version of it. Items lie in collections, and a collection is private until you share it.

On this page, `https://prompts.example.com` stands for the address of your server.

## The website

- **New** (`/new`, and the first page): drop a folder with one skill or many, a zip, or a single file. The page shows what it would save, and names the files that it leaves out. You can do this before you sign in.
- **Library** (`/library`): all your items, with a search. Select several to move them into another collection.

![The library with skills, instructions, an agent and an MCP configuration in two collections](images/screenshots/library.png)

- **Item**: its files, the command that installs it, and a list of the scripts, hooks, commands and hidden characters in it. **History** restores an old version, and **Compare** shows what changed between two.

![A skill with its install command, its file tree and a preview of SKILL.md](images/screenshots/item.png)

- **Editor**: your draft stays in the browser until you save or sign out. When somebody saved a newer version in the meantime, the page joins the two. For a file that both of you changed, you choose the side to keep.
- **Collection**: a **read link** lets somebody without an account read and install it, until the link ends or you revoke it. **Publish** opens it to everyone, after you have looked at its files. An admin has to allow publishing for your account.
- **Public** (`/public`): what people have published on this server.
- **Settings** (`/settings`): tokens for programs, the export of everything you have, and the deletion of the account.
- **Admin** (`/admin`): who may publish, and whether new people can make an account.

## The CLI

Sign in once on each machine. Then save something from one project and install it in another:

```bash
npm install -g lynxprompt
lynxp login --server https://prompts.example.com
lynxp push .claude/skills/tidy-notes
cd ../other-project
lynxp pull tidy-notes
```

`lynxp` keeps the server for later commands. Without `--server`, the first login goes to the hosted instance.

`push` and `pull` link the files to their item in `.lynxprompt/items.json`. Commit that file. After that, the commands need no name:

```bash
lynxp status   # what differs between here and the server
lynxp diff     # the same, line by line
lynxp pull     # brings newer versions
lynxp push     # saves your changes as a new version
lynxp check    # finds broken files, without a login or the network
```

`lynxp pull` also takes the address of an item or collection, or a read link. `lynxp mcp` lets an agent search your library over MCP.

The [page of the CLI](https://github.com/GeiserX/LynxPrompt/blob/main/cli/README.md) has every command, the questions that it asks, and what a script needs. Other ways to install it are in [Getting started](getting-started.md#install-the-other-parts).

## The VS Code extension

1. Install [`LynxPrompt.lynxprompt`](https://marketplace.visualstudio.com/items?itemName=LynxPrompt.lynxprompt) from the Marketplace.
2. Run **LynxPrompt: Sign In** in the command palette, and enter the address of your server.
3. Run **LynxPrompt: Pull**, **LynxPrompt: Push** or **LynxPrompt: Compare with the Server**.

The extension shares its login and its links with `lynxp`, so you can use both. [Its page](https://github.com/GeiserX/lynxprompt-vscode) has the rest.

## The GitHub Action

The action checks the files of the agents in a repository, and a broken file fails the job. With a server, it also names the files that differ from it, but these do not fail the job. It changes nothing.

```yaml
- uses: GeiserX/lynxprompt-action@<commit> # v2.0.0
  with:
    server: https://prompts.example.com       # without it, only the files are checked
    token: ${{ secrets.LYNXPROMPT_TOKEN }}    # only for private items
```

Its token only needs to read, and only the collection that the repository uses. [The page of the action](https://github.com/GeiserX/lynxprompt-action) has a whole workflow and the commit to use.

## The API

The API is at `/api/v2` of your server. Make a token under **Settings** and send it with each request:

```bash
curl -fsS -H "Authorization: Bearer $LYNXPROMPT_TOKEN" "https://prompts.example.com/api/v2/items?q=notes"
curl -fsS -H "Authorization: Bearer $LYNXPROMPT_TOKEN" -o item.zip "https://prompts.example.com/api/v2/items/$ID/archive"
curl -fsS "https://prompts.example.com/api/v2/public/items"
```

The first command finds your items by name and description. The second one downloads the files of an item by its `id`. The third one lists the public items and needs no token.

A token can read, or read and save, in all your collections or in one. It cannot publish, move items or change settings.

[openapi.yaml](https://github.com/GeiserX/LynxPrompt/blob/main/spec/openapi.yaml) lists every operation, and [API v2](https://github.com/GeiserX/LynxPrompt/blob/main/spec/api-v2.md) has the rules that they share. The old `/api/v1` is gone and answers 410.
