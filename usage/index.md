# Usage

An item is one skill, one file with instructions such as `AGENTS.md`, one agent or one MCP configuration. Every save makes a new version. Items are kept in collections, and a collection is private until you share it.

On this page, `https://prompts.example.com` stands for the address of your server.

## The website

- **New** (`/new`, and the home page): drop a folder with one or more skills, a zip, or a single file. The page shows what it will save and names the files that it leaves out. You can do this before you sign in.
- **Library** (`/library`): all your items, with a search. Select several to move them into another collection.

![The library with skills, instructions, an agent and an MCP configuration in two collections](<https://geiserx.github.io/LynxPrompt/images/screenshots/library.png>)

- **Item**: its files, the command that installs it, and a list of the scripts, hooks, commands and hidden characters in it. On an item of someone else, the page also says where the files of the zip belong. **History** restores an old version, and **Compare** shows what changed between two.

![A skill with its install command, its file tree and a preview of SKILL.md](<https://geiserx.github.io/LynxPrompt/images/screenshots/item.png>)

- **Editor**: your draft stays in the browser until you save or sign out, or until someone signs in there with another account. If someone saves a newer version while you edit, the page combines the two. For a file that both of you changed, you choose which one to keep.
- **Collection**: a **read link** lets someone without an account read and install it, until the link expires or you revoke it. **Publish** opens it to everyone, after you have looked at its files. An admin has to allow publishing for your account first.
- **Public** (`/public`): what people have published on this server.
- **Settings** (`/settings`): create tokens for programs, export everything you have, and delete your account.
- **Admin** (`/admin`): who can publish, and whether new people can create an account.

## The CLI

`lynxp` needs Node 22 from 22.21 on, or Node 24.5 or newer. `npx lynxprompt` runs the same program without installing it. A public item or a read link needs no account. For your private items, sign in once on each machine. Then save something from one project and install it in another:

```
npm install -g lynxprompt
lynxp login --server https://prompts.example.com
lynxp push .claude/skills/tidy-notes
cd ../other-project
lynxp pull tidy-notes
```

`lynxp` keeps the server for later commands. Without `--server`, the first login goes to the hosted instance.

`push` and `pull` link the files to their item in `.lynxprompt/items.json`. Commit that file. After that, the commands need no name:

```
lynxp status   # what differs between here and the server
lynxp diff     # the same, line by line
lynxp pull     # gets newer versions
lynxp push     # saves your changes as a new version
lynxp check    # finds broken files, without a login or the network
```

To install an item copies its files into your project. For files of someone else, `lynxp` first lists them, names scripts and hidden characters, and asks. It runs none of them. It asks again for every new version. Instructions such as `AGENTS.md` are the exception: when `lynxp` knows their place, it writes them, and every new version of them, without this question.

`lynxp pull` also takes the address of an item or collection, or a read link. `lynxp mcp` lets an agent search your library over MCP. The [CLI page](<https://github.com/GeiserX/LynxPrompt/blob/main/cli/README.md#mcp>) shows how to add it, how to see that it works, and what an agent may do.

The [CLI page](<https://github.com/GeiserX/LynxPrompt/blob/main/cli/README.md>) describes every command, the questions that it asks, and how to use it in a script. Other ways to install it are in [Getting started](<https://geiserx.github.io/LynxPrompt/getting-started/index.md#install-the-other-parts>).

## The VS Code extension

1. Install [`LynxPrompt.lynxprompt`](<https://marketplace.visualstudio.com/items?itemName=LynxPrompt.lynxprompt>) from the Marketplace.
2. Run **LynxPrompt: Sign In** in the command palette, and enter the address of your server.
3. Run **LynxPrompt: Pull**, **LynxPrompt: Push** or **LynxPrompt: Compare with the Server**.

The extension shares its login and its links with `lynxp`, so you can use both. [Its page](<https://github.com/GeiserX/lynxprompt-vscode>) describes the rest.

## The GitHub Action

The action checks the agent files in a repository, and a broken file fails the job. If you name a server, it also lists the files that differ from the server. Those do not fail the job. The action changes nothing.

```
- uses: GeiserX/lynxprompt-action@<commit> # v2.0.0
  with:
    server: https://prompts.example.com       # without it, only the files are checked
    token: ${{ secrets.LYNXPROMPT_TOKEN }}    # only for private items
```

A token that can only read is enough, limited to the collection that the repository uses. [The page of the action](<https://github.com/GeiserX/lynxprompt-action>) has a whole workflow and the commit to use.

## The API

The API is at `/api/v2` of your server. Create a token under **Settings** and send it with each request. For the files of a read link, send the part of the link after `#` instead:

```
curl -fsS -H "Authorization: Bearer $LYNXPROMPT_TOKEN" "https://prompts.example.com/api/v2/items?q=notes"
curl -fsS -H "Authorization: Bearer $LYNXPROMPT_TOKEN" -o item.zip "https://prompts.example.com/api/v2/items/$ID/archive"
curl -fsS "https://prompts.example.com/api/v2/public/items"
```

The first command searches your items by name and description. Each word also matches inside a longer one, so `invoice` finds `invoices`, but `invoices` does not find `invoice`. The second downloads the files of one item by its `id`. The third lists the public items and needs no token.

To store something new, send its files as a zip. This example saves the skill in the folder `tidy-notes`:

```
zip -r tidy-notes.zip tidy-notes
curl -fsS -H "Authorization: Bearer $LYNXPROMPT_TOKEN" \
  -F "meta={\"collectionId\":\"$COLLECTION\",\"kind\":\"skill\",\"description\":\"Sorts the notes of a week\"};type=application/json" \
  -F "archive=@tidy-notes.zip;type=application/zip" \
  "https://prompts.example.com/api/v2/items"
```

`$COLLECTION` is the id of a collection, the last part of the address of its page, after `/c/`. The name of the skill comes from its `SKILL.md`. The description comes from there too, unless you send `description`, as here. The answer has the `id` of the new item. Every run makes another item. For a new version of one that is there, use `saveVersion` in the list of operations below.

A token can read, or read and save. It works for all your collections or for one. It cannot publish, move items or change settings.

[openapi.yaml](<https://github.com/GeiserX/LynxPrompt/blob/main/spec/openapi.yaml>) lists every operation, and [API v2](<https://github.com/GeiserX/LynxPrompt/blob/main/spec/api-v2.md>) has the rules that all of them follow. The old `/api/v1` is gone and answers 410.
