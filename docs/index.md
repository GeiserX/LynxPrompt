---
hide:
  - navigation
---

# LynxPrompt { .lp-visually-hidden }

<p align="center">
  <img src="images/banner.svg" alt="LynxPrompt" width="100%">
</p>

<p align="center">
  <a href="https://hub.docker.com/r/drumsergio/lynxprompt/tags"><img alt="Release" src="https://img.shields.io/docker/v/drumsergio/lynxprompt?sort=semver&style=flat-square&logo=docker&label=release"></a>
  <a href="https://hub.docker.com/r/drumsergio/lynxprompt"><img alt="Docker pulls" src="https://img.shields.io/docker/pulls/drumsergio/lynxprompt?style=flat-square&logo=docker"></a>
  <a href="https://github.com/GeiserX/LynxPrompt/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/GeiserX/LynxPrompt?style=flat-square&logo=github"></a>
  <a href="https://github.com/GeiserX/LynxPrompt/blob/main/LICENSE"><img alt="License" src="https://img.shields.io/github/license/GeiserX/LynxPrompt?style=flat-square"></a>
</p>

---

**LynxPrompt** is a self-hosted home for the files that steer your coding agents: skills, instructions such as `AGENTS.md`, agents and MCP configurations. You save them once. The [CLI and the other clients](usage.md) install them in every project, for the agents that you use.

This site is about running your own server. There is also a hosted instance at `https://lynxprompt.com`, which you can try without installing anything.

<div class="grid cards" markdown>

-   :material-docker: **[Run it with Docker](getting-started.md)**

    ---

    One compose file, one `.env`, two commands. PostgreSQL is included.

-   :material-kubernetes: **[Run it on Kubernetes](kubernetes.md)**

    ---

    A Helm chart, with all secrets in one Secret of your own.

-   :material-key-variant: **[Back it up](backup.md)**

    ---

    A dump of the database, and the data key in another place.

-   :material-arrow-up-bold-circle: **[Come from 4.x](https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md)**

    ---

    Version 5 starts next to 4.x and brings the data over. You can go back.

</div>

![The library with skills, instructions, an agent and an MCP configuration in two collections](images/screenshots/library.png)

## What it does

- Keeps whole folders: a skill with its scripts and pictures is one item. Every save makes a version, and you can compare and restore them.
- Installs an item where the agent reads it. The list of agents and places is in [install-paths.json](https://github.com/GeiserX/LynxPrompt/blob/main/spec/install-paths.json).
- Never replaces a file that you changed, unless you say so.
- Shares a collection with a read link, or publishes it for everyone. A new collection is private.
- Shows the scripts, hooks, commands and hidden characters in an item before you install or publish it.
- Gives programs tokens that can read or write, for everything or for one collection.

## What it does not do

- It does not run your agents, and it does not call an AI model.
- It has no mail server of its own. For sign-in it needs your mail server, GitHub or Google.

## How it runs

```mermaid
flowchart LR
    BR[Browser]
    CLI[lynxp, VS Code extension,<br/>GitHub Action]
    PX[Your reverse proxy]
    APP[lynxprompt<br/>pages and API, port 3000]
    CMD[instance commands<br/>fresh, import, migrate, rewrap]
    DB[(PostgreSQL<br/>contents sealed)]
    SMTP[Your mail server,<br/>GitHub or Google]

    BR <--> PX
    CLI <--> PX
    PX <--> APP
    APP <--> DB
    CMD --> DB
    APP --> SMTP
```

- The image is `drumsergio/lynxprompt` for amd64 and arm64. It runs as user 1001, with a read-only root file system and without capabilities.
- Contents, paths and notes are sealed with `DATA_ENCRYPTION_KEY` before they go into the database. Names and descriptions of items, email addresses and dates are not. The contract has the [full list](https://github.com/GeiserX/LynxPrompt/blob/main/spec/sealing.md).
- Tables change only when you run a [command](configuration.md#commands). The server starts only if the database is ready and the key is right.

## Privacy

- All data is in your PostgreSQL. LynxPrompt keeps no other files.
- The server contacts only what you set up: your mail server, GitHub, Google and Cloudflare Turnstile. If you set up your own Umami, the visitor's browser sends each visit there.
- An admin inside the site cannot see the names or contents of private items. Whoever runs the server and has its database also holds the key, so its operator could read your files.
- You can export everything in your account, and delete the account.

## Getting help

- If something is broken, read [Troubleshooting](troubleshooting.md). Then open an issue as in [Reporting a bug](troubleshooting.md#reporting-a-bug).
- To report a security problem, follow the [security policy](https://github.com/GeiserX/LynxPrompt/blob/main/SECURITY.md) and do not open a public issue.
- The [releases page](https://github.com/GeiserX/LynxPrompt/releases) lists what changed in each version.
- To send a change, read [Development](development.md) and [CONTRIBUTING.md](https://github.com/GeiserX/LynxPrompt/blob/main/CONTRIBUTING.md).

## Useful tools & discounts

Looking for a VPS to self-host LynxPrompt (up to 20% off a first 12+ month plan for new customers with code `ZETQINFOOMAB`), a managed host, uptime monitoring for your instance, or companion GeiserX tools? See [Tools & Discounts](tools.md).

## License

LynxPrompt is released under the [AGPL-3.0-or-later](https://github.com/GeiserX/LynxPrompt/blob/main/LICENSE) license.
