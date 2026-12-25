# Clients

These rules hold for every client: command line, editor extension, GitHub Action and MCP server. [client.json](client.json) has the cases. Command names and arguments belong to each client and are not part of this contract.

## One server

- A command reads the server address once, from the settings of the person or the machine. It uses that origin for every request, for the token and for the sign-in page.
- The person can also name the server in the command itself, with the address of an item, a collection or a share link. Such an address chooses the server for this one command and is not saved. The token is the one that belongs to exactly that origin, or none. When the environment names another server, or two addresses name two servers, the client refuses before it sends anything.
- A client never takes a server or a token from a file of the repository or from workspace settings.
- The address is `https`. Plain `http` is allowed for this computer, and for a private network after the person confirmed that server on this machine. The cases are under `server`.
- The client follows no redirect. An answer with status 3xx is a failure.
- Every id fits the pattern of `Id` in [openapi.yaml](openapi.yaml) before it goes into an address, wherever it comes from.

## Sign in

The client checks `loginId`, builds `<origin>/signin?cli=<loginId>` itself, and prints that address. It starts the browser with the system program directly, with the address as one argument: `open` on macOS, `xdg-open` on Linux, `rundll32 url.dll,FileProtocolHandler` on Windows. No shell, no PowerShell and no package that uses one takes part.

## Before anything is written

1. The client checks the download against the limits, the path rules, the manifest and [kinds.json](kinds.json). An import keeps old versions that break the rules of their kind, but never as the current one, so an owner still gets every imported item.
2. It works out every place, and checks them by [install-paths.md](install-paths.md).
3. It asks for approval of a link that came with the repository.
4. It asks for consent to files of other people.
5. It writes.

When a step fails, nothing is written and the exit code is 2.

### Approval of a link

A tracking file can arrive with a repository that someone else wrote. So an entry counts on this machine only after the person approved it here. The approval names server origin, item id and target path. It lies in the settings folder of the person, outside every repository. It is recorded after the write or the save has succeeded. Installing an item by hand approves it. A `pull` and a `push` both need it, for the person's own items too. Without a terminal, the command has to name the item and the target.

### Consent to files of other people

`mine` in an answer says whether the item belongs to the account in use. It counts only when the request carried the login of an account. With a read link or without a login, every item is someone else's, whatever the answer says. The same holds for `repositoryPath`: a client uses it only for an item that is the person's own. For any other item the place is unknown. An item that is not `mine` needs consent on the first install and again for every new version. The client records the version that the person agreed to, next to the approvals, and compares with that record only. The version in a tracking file proves nothing, because the file can come with a repository. The one exception is an item of kind `instructions` that goes to a place for instructions. A place for commands or for agent files needs consent whatever the kind, because programs run what lies there.

The question lists every file with size and execute bit. A client may add facts that it found, such as a script or a hook. The facts never decide whether it asks, because a reader of file contents can miss one.

Without a terminal the client refuses, unless the command names the exact version and has `--allow-commands`.

## Before anything is sent

- The client lists every file that goes up for the first time.
- A line, a note or a file name that looks like a secret needs a yes. `secret_like_text` and `secret_file_name` in [findings.json](findings.json) say which ones. Without a terminal, only an option that the person gave counts as a yes. The MCP server refuses them, because no person sees the question there.
- The secret of a token or of a read link goes into the `Authorization` header and nowhere else. A client refuses an argument that holds one and is not the whole address of a share link. It never puts one into an address, a search or a message.

## Writing and reading files

- Below the project folder or the home folder, no folder on the way is a symbolic link or a junction. The file itself is neither a link nor a file with a second hard link. This holds for reading too: `push`, `diff`, `status` and `check` refuse such a file and name it.
- Each file is written to a new file in the same folder and then renamed over the old one. A client never writes into an existing file.
- An existing file that no approved link covers, or that is changed, is replaced only after the person agrees.
- On a failure in the middle, the tracking file keeps its old state and the client names the files that are done.

## Text on the screen

Names, descriptions, notes, paths, machine names and messages from the server or a repository can hold anything. The client makes control and hidden characters visible, takes out the secrets of tokens and read links, and breaks up the commands of a CI log. A name that is longer than `nameCharacters` is cut before it is shown. The rule and its cases are under `output`.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Clean: done, or nothing to do |
| 1 | `check` and `status` found differences |
| 2 | The command failed, or stopped at a choice that nobody made |
