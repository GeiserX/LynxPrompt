# User journeys

These are the things that people do with LynxPrompt, and how each one went in the last test.

Automated test visitors walked the journeys. No person took part. Each visitor got a goal and the files of an invented person. It saw only what that person sees, such as the pages, the documentation, the terminal and the mailbox. A second check compared the pictures and the answers of each walk with the goal. All names, addresses and files were invented.

| Round | Date | What was walked | Commit | Walks |
|---|---|---|---|---|
| First | 2026-12-26 | 5.0.0-rc.2 | `4e57eb9a` | 18 |
| Second | 2026-12-27 | The same journeys on the corrected version | `4d8eacfb` | 5 |

The first round had 99 tasks: 40 were done, 48 were done with a minor issue, 9 needed a workaround or a hint, and 2 failed. The second round had 30 tasks: 11 were done, 17 were done with a minor issue, 2 needed help, and none failed.

Six more walks were controls. They ran on copies with faults that we had put in. The visitors found every fault.

## Surfaces and visitors

- **Surfaces:** the website on a computer and on a phone, email sign-in, `lynxp` in a terminal, the MCP server, the HTTP API, the self-hosted server with Docker Compose, its administration, and the documentation.
- **Visitors:** somebody who meets the product for the first time, a developer with much to store, a developer who writes a program against the API, somebody who gets a link from a colleague, a coding agent, and somebody who runs the server.

## The journeys

"First result" is the time until the visitor had something useful on the screen. It is the time of an automated visitor, so it says nothing about the time of a person. Two visitors walked some journeys in the first round. Then the table gives both outcomes and the time of the first visitor. A dash means that nobody walked the journey again. "With help" means that the visitor needed a workaround or a hint, or used something that was not visible on the screen.

| Where | Journey | First round | First result | Second round | First result |
|---|---|---|---|---|---|
| Website | Understand what this is and whether it is for me | done (both) | 9 s | done | 9 s |
| Website | Get my first folder in, under my own account | minor issue, done | 9 s | done | 8 s |
| Website | Find it again and learn how to use it | minor issue, done | 8 s | done | 11 s |
| Website | Leave the computer, come back later | done (both) | 14 s | done | 10 s |
| Website | Add an untidy old folder | minor issue (both) | 31 s | minor issue | 10 s |
| Website | Take my things and leave for good | failed, minor issue | 31 s | minor issue | 31 s |
| Website on a phone | Look around before I make an account | done (both) | 14 s | - | - |
| Website on a phone | Keep my text there from the phone | minor issue, done | 59 s | - | - |
| Website on a phone | Change one word on the phone | done (both) | 41 s | - | - |
| Website on a phone | Come back through my own saved address | minor issue (both) | 78 s | - | - |
| Website on a phone | See what I can decide about my account | minor issue (both) | 13 s | - | - |
| Self-hosted server | Get it running on my computer | done (both) | 39 s | - | - |
| Self-hosted server | Get in for the first time and save something real | done (both) | 26 s | - | - |
| Self-hosted server | Be the one in charge of my server | minor issue (both) | 31 s | - | - |
| Self-hosted server | Switch it off, start it again tomorrow | with help, done | 33 s | - | - |
| Self-hosted server | Take it away completely | with help, minor issue | 29 s | - | - |
| Command line | Get the tool and know what it will do | with help, minor issue | 26 s | - | - |
| Command line | Have my two things kept | minor issue, done | 62 s | - | - |
| Command line | Use them in the other project | done (both) | 11 s | - | - |
| Command line | Change something and carry it over | done (both) | 12 s | - | - |
| Command line | See what is different, undo one of two changes | done (both) | 8 s | - | - |
| Command line | Hand the computer back | minor issue, done | 14 s | - | - |
| Website | Get 14 helpers into a new account | minor issue | 87 s | minor issue | 14 s |
| Website | Change one skill twice, see the difference, go back | minor issue | 107 s | minor issue | 43 s |
| Website | Sort nine of fourteen items into two groups | minor issue | 81 s | done | 25 s |
| Website | Find things without knowing their names | minor issue | 56 s | minor issue | 6 s |
| Website | Give a build server narrow access, then take it away | done | 20 s | done | 33 s |
| Website | Take everything out and close the account | with help | 9 s | minor issue | 11 s |
| Command line | Install, sign in, carry a skill and AGENTS.md to the other machine | done | 70 s | done | 69 s |
| Command line | Both change the same skill, in different files | minor issue | 20 s | minor issue | 16 s |
| Command line | Both change the same line | minor issue | 12 s | minor issue | 12 s |
| Command line | A nightly script with nobody at the keyboard | minor issue | 119 s | minor issue | 85 s |
| Command line | A build that goes red for broken agent files | minor issue | 32 s | minor issue | 18 s |
| Command line | Rescue the files in the home folder, then hand the machine back | minor issue | 14 s | minor issue | 22 s |
| HTTP API | First call: put a skill in and read it back | minor issue | 119 s | - | - |
| HTTP API | New versions and an exact download | done | 43 s | - | - |
| HTTP API | Load the rest, search, and walk through a long list | minor issue | 89 s | - | - |
| HTTP API | A narrow credential for a partner's program | done | 89 s | - | - |
| HTTP API | Tell apart every way in which access fails | with help | 70 s | - | - |
| HTTP API | Two programs save the same skill at once | done | 105 s | - | - |
| Website | Sign in after a typing mistake, and open an old link again | minor issue | 81 s | minor issue | 41 s |
| Website | Bring in a folder full of odds and ends | minor issue | 43 s | done | 37 s |
| Website | Very long texts and unusual names | failed | 37 s | minor issue | 31 s |
| Website | Let a colleague read a skill written at two in the morning | done | 136 s | minor issue | 104 s |
| Website | Change the same text in two tabs | minor issue | 23 s | minor issue | 17 s |
| Website | Throw something away and want it back | minor issue | 87 s | minor issue | 47 s |
| Website, admin | Bring the files in, in two groups | minor issue | 57 s | - | - |
| Website, admin | Let a colleague without an account see one group for a while | minor issue | 24 s | - | - |
| Website, admin | Take the access back and give a new one | minor issue | 29 s | - | - |
| Website, admin | Try to open a group to everyone, find out what is needed | done | 19 s | - | - |
| Website, admin | As the person who runs the site, allow it | minor issue | 88 s | - | - |
| Website, admin | Open the group to everyone | minor issue | 189 s | - | - |
| Read link and public page, on a phone | Read what a colleague sent | done | 13 s | - | - |
| Read link and public page, on a phone | Judge whether someone's helpers are safe | minor issue | 14 s | - | - |
| Read link and public page, on a phone | Get one of them for own use | minor issue | 6 s | - | - |
| Read link and public page, on a phone | Sign up on the phone and keep something there | minor issue | 43 s | - | - |
| Read link and public page, on a phone | Open the same account on the computer | done | 31 s | - | - |
| Command line, MCP | Get the tool and sign this computer in | minor issue | 67 s | - | - |
| Command line, MCP | Put two things in from the project | done | 12 s | - | - |
| Command line, MCP | Write the configuration for the agent | with help | 35 s | - | - |
| Command line, MCP | Allow the agent to save as well | with help | 30 s | - | - |
| MCP | Find the right skill and answer from its files | done | 8 s | - | - |
| MCP | Save an improved version | minor issue | 9 s | - | - |
| MCP | Save something new | minor issue | 8 s | - | - |
| MCP | Find something that a stranger made public | done | 2 s | - | - |
| MCP | Try to save something that should not go there | minor issue | 4 s | - | - |
| Self-hosted server | Install it for real use and sign in | with help | 54 s | - | - |
| Self-hosted server | Give the server its own name and legal texts | done | 37 s | - | - |
| Self-hosted server | Put it behind the own reverse proxy | done | 33 s | - | - |
| Self-hosted server | Become the one in charge, decide who joins and who publishes | minor issue | 52 s | - | - |
| Self-hosted server | Find out why it does not start after a change | minor issue | 24 s | - | - |
| Self-hosted server | Install it to try it out, and save two things | done | 83 s | done | 45 s |
| Self-hosted server | Make a backup that would survive the computer | done | 16 s | done | 20 s |
| Self-hosted server | Lose everything and get it back | minor issue | 98 s | with help | 83 s |
| Self-hosted server | Change the key because someone may have seen it | minor issue | 57 s | with help | 51 s |
| Self-hosted server | Install an update as documented | minor issue | 48 s | minor issue | 62 s |
| Self-hosted server | Remove it and list what is left | with help | 31 s | done | 29 s |

Two journeys needed help in the second round:

- **Lose everything and get it back:** the image with the tag 5.0.0 was not on Docker Hub yet, so the visitor had to choose another tag.
- **Change the key because someone may have seen it:** the visitor followed a link that was outside of the visible part of the page.

## Corrected findings

231 findings were confirmed. 177 are corrected, 19 are corrected in part, and 35 are open. None was a blocker. All 18 major ones are corrected:

| Now | Commits |
|---|---|
| The backup page lists every file to keep, and the restore steps ask for them. | `512c7889` |
| After the deletion of an account, the front page says that the account and everything in it are gone from the server. | `6c2d9d0d` |
| A draft of a deleted item keeps its text on the screen, and you can save it as a new item. | `2ed5e9bf`, `8625bb15` |
| New names the files that it did not use, also after the sign-in and after a save. | `bc7b1dfe` |
| New says that the collection already has an item with this name, and links to its editor. | `4b04c39b`, `d9c4b586` |
| You can correct the text of a skill on New when it cannot be saved yet. | `75ce8632`, `2522f743` |
| `lynxp mcp --write` says at the start that a login may only read. A refused save names the command to run. | `ead6f92d`, `c7270a2c`, `232ea19a` |
| A running MCP server takes over a new login. | `343da40d` |
| An agent can get all results of a long search. | `6da130bc` |
| A pull without a login that gets nothing ends with 2 and names the login command. | `a9c0bce4` |
| With `DB_SSL=true` and a database without TLS, the message names the cause and the setting. | `f27ab63c`, `140b5022`, `f69bb882` |
| In a script, a pull after a logout reports the failure and no longer looks like a success. | `a9c0bce4` |
| The README says who holds the encryption key and who can read your files. | `7d8999e9` |
| You can read what you type into Find and Replace in the dark theme. | `c9c884c0` |
| When the answer to a publish is lost, the next press checks first what happened. | `10234c2a` |
| The reason for a failed save stands at the Save button. | `04be321e` |
| The sign-in page says that signing in deletes the unsaved drafts of another account, and how to keep them. | `2e422065`, `807ba482` |
| New, Move and the item page say when everyone with a read link can read the item. | `ef58fa55`, `24732b62` |

## Open findings

The project takes these for a later version. They are minor, and related findings share one line. The rest is cosmetic.

**Website**

- The front page does not say that the hosted service is free.
- Settings has no list of the browsers where an account is signed in.
- A used sign-in link looks valid until you press its button.
- After a failed page during the sign-in, a second press says that the link does not work. It does not say that the first press can have used it up.
- The search finds an item only when every word is in its name or description.
- The page recognises its own export, but it cannot read it back as a whole.
- When two tabs changed one file, you can keep only one whole side.
- A public item or collection does not say that its owner stays unnamed.
- Nothing in a list shows which items have scripts.
- Two `AGENTS.md` files in one collection look the same, apart from their size and date.
- On New, two skills with one name from different folders look the same.
- "New collection" in the library leaves the page, so the ticks are lost.
- On a phone, an item page shows its buttons and the install box before the files.
- Wide tables on a phone or in a narrow window do not show that they scroll sideways.
- When a file looks like it holds a password, Save stays active below the warning, and a second press does nothing that you can see.
- When the scripts of a page do not load, its buttons do nothing and no message says why.
- The editor says that a name has a hidden character, but not which one.
- Sign-out can wait up to 3 minutes for a server that does not answer.
- Settings does not say why the storage in use is larger than the files.
- The page of a read link does not say what LynxPrompt is.
- The security page says that you see the files before they become public. The dialog shows only their names and what was found in them.
- The collection page says "a file with this name" before it gives a name.

**Command line, MCP and API**

- When Git brings a newer `items.json` but old copies of the files, `lynxp push` saves the old text as the newest version. The newer text stays in the history.
- `lynxp check` also fails for a file that differs from its linked version. No option limits it to broken files.
- `lynxp diff` does not show the command that undoes a change.
- `lynxp pull` has no option that fails when one of several items is missing.
- `lynxp status` shows no name for an account without a name.
- An agent cannot list the collections, delete an item or read a part of a long file.
- An agent cannot see that an item is public, and it cannot name the instructions or the MCP configuration that it saves.
- The API gives one message for several different faults in a `SKILL.md`.

**Self-hosted server**

- No command ends every sign-in of the server.
- An admin cannot invite one email address.
- No page shows the version of the server. A command does.
- Mail has no setting for an own certificate authority.
- The Kubernetes page does not describe the way back to an earlier version.
- Without the Compose file, a missing `TRUSTED_PROXY` gives only a warning.

## Results without a fault

- Files that were chosen before the sign-in were still there after it, with their folders and their executable marks.
- Restoring an old version never removed a newer one.
- When a colleague had saved a newer version, `lynxp push` refused to overwrite it and named the next steps.
- A read link or a token that was taken back stopped working at once.
- A token for one collection opened no other one.
- Nothing asked for a key of an AI provider.
- A backup brought back every account and item on an empty server.

## Not checked

| Not checked | What would reach it |
|---|---|
| Sign-in with GitHub or Google, and Turnstile | A person with real keys |
| The VS Code extension and the GitHub Action | A walk after their release for version 5 |
| `lynxp` on Windows and macOS, and its Homebrew, Chocolatey, Snap and AUR packages | A computer with each of them |
| Real mail delivery and spam folders | A real mailbox at some large providers |
| Real phones | A phone. The walks used the touch emulation of a browser |
| The light theme | A walk in it. Only some pages were looked at |

These shortcuts were taken:

- lynxprompt.com, the npm registry, the raw files on GitHub and the documentation site were local copies with the real addresses.
- 5.0.0 was not released, so its image was built from the walked commit and tagged locally. The update journey used a second local build as the next version.
- The pictures of the two longest website walks were not looked at by a second visitor who did not know the goal.

This way of testing cannot say how something feels or whether a person would come back. It also cannot say how the pages work with a real screen reader, or how many real users succeed.

## Walk it yourself

Choose a journey from the table, use your own files, and write down what happens while you do it.

> Tell us where you paused, guessed, waited, or saw a result you did not trust.

[Open an issue](https://github.com/GeiserX/LynxPrompt/issues) with your notes. Leave out keys, passwords and private text.
