# The shared client

This package holds what every LynxPrompt client does. It calls API v2, keeps the login, checks downloads, writes files, links places to items and compares them. `lynxp`, the editor extension and the GitHub Action use the same code. The rules are in [spec/client.md](../../spec/client.md), [install-paths.md](../../spec/install-paths.md) and [tracking.md](../../spec/tracking.md).

## Get it

There is no package of its own. `lynxprompt` on npm holds the bundled client with its types as `lynxprompt/client`, so it has the version of the CLI and comes out with it. It installs nothing else.

```bash
npm install --save-dev --save-exact lynxprompt
```

The extension and the Action bundle it with esbuild like any other module. It runs on Node 22 from 22.21 on, or Node 24.5 or newer, and not in a browser. The types need `@types/node`.

## Use it

```ts
import { Problem, pull, Settings, type Ui } from "lynxprompt/client";

const ui: Ui = {
  // Yes, no, or null when nobody is there to answer
  ask: async (question, about) => confirmInYourWindow(question, about),
  tell: (line) => showInYourLog(line),
};
const context = { ui, settings: new Settings(), userAgent: "lynxprompt-vscode/5.0.0" };

try {
  const items = await pull(context, { cwd: folder, what: ["tidy-notes"] });
} catch (error) {
  if (error instanceof Problem) showError(error.line, error.code);
  else throw error;
}
```

| Function | What it does |
|---|---|
| `login`, `logout` | The login of this machine, shared with `lynxp` |
| `push`, `pull`, `status`, `diff`, `check` | The commands, with their results as data |
| `projectFolder` | The project around a folder. The places in every result start there |
| `openSession` | The server and the token of one command, and `api` with the single calls |

## What a caller has to know

- **The functions check by themselves.** They use `ui.ask` before they write files of someone else or use a link that came with a repository. They also ask before they send text that looks like a secret. No check is left to the caller.
- **`ui.ask` returns `null` when nobody can answer.** The function then stops with a `Problem` and has written nothing. Never return `true` for a person.
- **Show every `about` line with the question.** They name the files.
- **A `Line` is safe to print.** Hidden and control characters in it are visible already. Build your own with `` line`…` ``. Names in the results are as the server sent them, so put those through `line` or `visible` too. A web view still has to escape HTML. In a CI log, use `forCi`.
- **`login` can show the code in your window.** Give `show`, and it prints nothing and starts no browser. An abort of `signal` ends the wait with the code `stopped`. Nothing is saved then, and an older login stays. When a token may be on its way, this takes up to three seconds, to end that token too. Show the message: it says so when a login may still count on the server.
- **`ui.ask` can get a `signal` as its third argument.** After its abort nobody waits for the answer, so close the question.
- **`logout` ends the login of the server in use.** Give `server` when the person agreed to one server. When another one is in use by then, nothing changes.
- **`pull` with `replace: "ask"`** puts every file that it replaces into the question, also one with values that were filled in. `true` is a yes that the person gave before.
- **`check` tells broken from edited.** `problems` is what an agent or the server would not take, and hidden characters. `changes` is what differs from the linked version. Without any file it returns an empty list, and `lynxp check` fails then. A gate has to do the same.
- **`push` returns `refused`** next to `pushed`. Look at both.
- **A `push` of several places can stop in the middle.** It then throws a `PushStopped`, which is a `Problem`. `pushed` and `refused` hold what was done before, and `at` is the place where it stopped.
- **Secrets are not in a `Line`.** The secret of a token or a read link shows as `lp_…` or `lpr_…`. Never print the first argument of a person before it went through `line`.
- **`openSession` gives checked answers too.** `api.version` refuses files that cannot lie on every disk, that are not the ones the server lists, or that do not fit their kind.
- **Never read a server address or a token from the settings of a workspace or repository.** `Settings` takes them from the person and the environment. An address in `what` of `pull` chooses the server too, so pass only what the person typed or chose. In an Action, set `LYNXPROMPT_API_URL` and `LYNXPROMPT_TOKEN`.
