# Clients

These rules hold for every client: the CLI, the editor extension, GitHub Action and MCP server. [client.json](client.json) has the cases. Command names and arguments belong to each client and are not part of this contract.

## One server

- A command reads the server address once, from the settings of the person or the machine. It uses that origin for every request, for the token and for the sign-in page.
- The MCP server runs for long, so it does the same for its whole run. Only when the server refuses the login, it reads the saved login of the same origin once more, and goes on with it if it is a new one. Then the server says which account and which collections it is for. If that is not known to be the same as before, the first save after it saves nothing and says so.
- The person can also name the server in the command itself, with the address of an item, a collection or a read link. Such an address chooses the server for this one command and is not saved. The token is the one that belongs to exactly that origin, or none. When the environment names another server, or two addresses name two servers, the client refuses before it sends anything.
- A client never takes a server or a token from a file of the repository or from workspace settings.
- The address is `https`. Plain `http` is allowed for this computer, and for a private network after the person confirmed that server on this machine. The cases are under `server`.
- The client follows no redirect. An answer with status 3xx is a failure.
- Every id fits the pattern of `Id` in [openapi.yaml](openapi.yaml) before it goes into an address, wherever it comes from.

## Sign in

The client checks `loginId`, builds `<origin>/signin?cli=<loginId>` itself, and prints that address. It starts the browser with the system program directly, with the address as one argument: `open` on macOS, `xdg-open` on Linux, `rundll32 url.dll,FileProtocolHandler` on Windows. No shell, no PowerShell and no package that uses one takes part.

`login --collection` takes the id of a collection: 32 hexadecimal digits, or the 25 characters that start with `c` of a hierarchy from 4.x. The client refuses anything else before it asks the server, because the page in the browser cannot tell a name from an id that is gone.

A person can stop the login at any time, also at the question about a server without https. Then the client saves nothing and keeps the login that is here. When a token may be on its way, the client waits a few seconds for it and ends it on the server. When it cannot be sure of that, the message says that a login may still work, and names the settings page where the person can revoke it.

## Before anything is written

1. The client checks the download against the limits, the path rules, the manifest and [kinds.json](kinds.json). An import keeps old versions that break the rules of their kind, but never as the current one, so an owner still gets every imported item.
2. It works out every place, and checks them by [install-paths.md](install-paths.md).
3. It asks for approval of a link that came with the repository.
4. It asks for consent to files of other people.
5. It writes.

When a step fails, nothing is written and the exit code is 2.

### Approval of a link

A tracking file can arrive with a repository that someone else wrote. So an entry counts on this machine only after the person approved it here. The approval names server origin, item id and target path. It lies in the settings folder of the person, outside every repository. For a pull it is recorded right after the yes and before the files are written, so the same pull can finish after a stop. It stays when that install fails. For a push it is recorded after the save has succeeded. An approval to receive is none to send: a copy that a push brings up to date may only receive. Installing an item by hand approves it. A `pull` and a `push` both need it, for the person's own items too. Without a terminal, the command has to name the item and the target.

Next to the approvals the client notes which version the files of a copy come from, as [tracking.md](tracking.md) says. That note approves nothing.

### Consent to files of other people

`mine` in an answer says whether the item belongs to the account in use. It counts only when the request carried the login of an account. With a read link or without a login, every item is someone else's, whatever the answer says. The same holds for `repositoryPath`: a client uses it only for an item that is the person's own. For any other item the place is unknown. An item that is not `mine` needs consent on the first install and again for every new version. The client records the version that the person agreed to, next to the approvals, and compares with that record only. This happens right after the yes, before the install has succeeded, and stays when the install fails. When there was nothing to write, nobody was asked, so nothing is recorded. The same holds after a no. The version in a tracking file proves nothing, because the file can come with a repository. The one exception is an item of kind `instructions` that goes to a place for instructions. A place for commands or for agent files needs consent whatever the kind, because programs run what lies there.

The question lists every file with size and execute bit. A client may add facts that it found, such as a script or a hook. The facts never decide whether it asks, because a reader of file contents can miss one.

Without a terminal the client refuses, unless the command names the exact version and has `--allow-commands`.

### Values that were filled in

A client can fill values into the variables of an item while it writes the files. They stay on this machine.

The tracking file is the only record of that, and it never holds a value:

- The client writes the tracking file before any file with a value, temporary files included. `filled` of the entry then names every target of the item. A new link is written with its new version, so after a stop its files show as missing and the same pull finishes the work. An existing link keeps its old base until all files are there. When this first write fails, nothing is changed.
- A push refuses everything in, above or below a place that any entry names in `filled`: changed files, new files and new items. A place counts also when it is no target any more.
- A push reads the tracking file again right before the request, after it has read the files. When the file has changed in between, the push stops.
- Another tracking file can name the same place: one of a project around this one, or of one below it. So a push also reads `filled` in the tracking files of all folders above the files, up to the home folder or the root of the disk. Such a file can only hold back a push. One that cannot be read holds it back too.
- An entry of version 4 that has variables, and is not in `items.json` yet, holds back a push of every place that holds its file.
- One thing takes the values back: a pull of the item that replaces the files here and fills in nothing. It writes the files of the server to all targets. It does the same at each other place in `filled` of the entry that exists, may hold the item and overlaps no link. Then it reads the places back. The last write of the tracking file removes from `filled` the places that hold only the files of the server. The client names every other file there. Until that is moved away, the place stays in the list.
- A run that was killed can leave a temporary file with a value. A reset looks for such files in the folder, or beside a single file, and names them like the other ones. It never deletes one, because the name does not prove who made it. The files of its own run do not count.
- When a file there cannot be read, the client stops before it changes anything.
- The list comes with the tracking file, so nobody trusts it. It can only hold back a push. A place in it needs the same approval as a target before anything is written there.

A person who removes the tracking file, or copies such a file to a place that no entry names, can send it.

## Before anything is sent

- The client lists every file that goes up for the first time.
- A line, a note or a file name that looks like a secret needs a yes. `secret_like_text` and `secret_file_name` in [findings.json](findings.json) say which ones. Without a terminal, only an option that the person gave counts as a yes. The MCP server refuses them, because no person sees the question there.
- The secret of a token or of a read link goes into the `Authorization` header and nowhere else. A client refuses an argument that holds one and is not the whole address of a read link. It never puts one into an address, a search or a message.

The answer to a save is lost when none comes, and also when something else answers in place of the server: a web page, a failure without the form of an error of the API, or an answer that the client cannot read. For a new version, the client asks again, twice at most. When it still does not know, it reads the item: with the files that it sent, the save counts. In every other case it says that nobody knows whether they were saved. It never sends a new item again by itself, because two items may have the same name.

## Writing and reading files

- Below the project folder or the home folder, no folder on the way is a symbolic link or a junction. The file itself is neither a link nor a file with a second hard link. This holds for reading too: `push`, `diff`, `status` and `check` refuse such a file and name it.
- Each file is written to a new file in the same folder and then renamed over the old one. A client never writes into an existing file. It removes only new files that it made itself in the same run. One that a killed run left is a file like any other. When it is in the way, the client names it and tells the person to look at it before deleting it.
- An existing file that no approved link covers, or that is changed, is replaced only after the person agrees. The question names every file that is replaced or deleted. Right before the client replaces or deletes a file, it compares the file once more with the one that the question was about. When they differ, it stops.
- Before anything is written, a pull names each file that is deleted or gets another execute bit, also when it asks nothing.
- On a failure in the middle, the tracking file keeps its old state, apart from `filled`, and the client names the files that are done.

## Text on the screen

Names, descriptions, notes, paths, machine names and messages from the server or a repository can hold anything. The client makes control and hidden characters visible, takes out the secrets of tokens and read links, and breaks up the commands of a CI log. A name that is longer than `nameCharacters` is cut before it is shown. The rule and its cases are under `output`.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Clean: done, or nothing to do |
| 1 | `check` and `status` found differences, or `check` found a problem or nothing to check |
| 2 | The command failed, or stopped at a choice that nobody made |

Without a login, a client cannot tell a private item from one that is gone. So it says that a login may be missing, and names the command. A `pull` of links that gets no item for this reason has failed. One that gets some of them has not: as with a login, it names the others and ends with 0. An item that the person named has to be there, with a login or without, or the `pull` fails. `status` ends with 1 as long as the server does not show one of them. That includes an entry of 4.x with the outcome `gone`, unless a newer link has its place. With a login such an entry is settled, and `status` only names it.

`check` tells a broken file from an edited one. `problems` of a place says what an agent or the server would not take. `changes` has the files that differ from the linked version, or is `null`. Both give exit code 1.

`check` is a gate for a CI job. So the fact `hidden_character` of [findings.json](findings.json) is a problem there: an agent reads such text, and a person does not see it in a review. The other facts are notes. A `check` that finds no file at all ends with the code `nothing` and exit code 1.
