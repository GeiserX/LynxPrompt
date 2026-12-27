<p align="center">
  <img src="https://raw.githubusercontent.com/GeiserX/LynxPrompt/main/docs/images/banner.svg" alt="LynxPrompt" width="900"/>
</p>

<p align="center">
  <a href="https://hub.docker.com/r/drumsergio/lynxprompt/tags"><img src="https://img.shields.io/docker/v/drumsergio/lynxprompt?sort=semver&style=flat-square&logo=docker&label=release" alt="Release"></a>
  <a href="https://github.com/GeiserX/LynxPrompt/actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/GeiserX/LynxPrompt/release.yml?branch=main&event=push&style=flat-square&logo=github&label=CI" alt="CI"></a>
  <a href="https://github.com/GeiserX/LynxPrompt/blob/main/LICENSE"><img src="https://img.shields.io/github/license/GeiserX/LynxPrompt?style=flat-square" alt="License"></a>
  <a href="https://hub.docker.com/r/drumsergio/lynxprompt"><img src="https://img.shields.io/docker/pulls/drumsergio/lynxprompt?style=flat-square&logo=docker&label=Docker%20pulls" alt="Docker pulls"></a>
  <a href="https://github.com/GeiserX/LynxPrompt/stargazers"><img src="https://img.shields.io/github/stars/GeiserX/LynxPrompt?style=flat-square&logo=github" alt="GitHub stars"></a>
  <a href="https://owndata.club/projects/lynxprompt/"><img src="https://owndata.club/assets/badge/member.svg" alt="Member of OwnDataClub"></a>
</p>

LynxPrompt is a self-hosted home for the files that steer your coding agents: skills, instructions such as `AGENTS.md`, agents and MCP configurations. You save them once, and `lynxp` installs them in every project for the agents that you use. Run it with Docker Compose or Helm, or try the hosted instance at [lynxprompt.com](https://lynxprompt.com) first.

<p align="center">
  <img src="https://raw.githubusercontent.com/GeiserX/LynxPrompt/main/docs/images/screenshots/library.png" alt="The library with skills, instructions, an agent and an MCP configuration in two collections" width="900">
</p>

> Coming from 4.x? Version 5 is a new installation next to it. [UPGRADING.md](UPGRADING.md) brings your data over.

## Features

- **Whole folders.** A skill with its scripts and pictures is one item. Every save makes a version, and you can compare and restore them.
- **Installed where the agent reads.** `lynxp pull` knows where Claude Code, Codex, Cursor, Copilot and [many more](spec/install-paths.json) look for their files. It never replaces a file that you changed, unless you say so.
- **Shared on purpose.** A collection is private until you create a read link or publish it. Before you publish, a review shows its scripts, hooks, commands and hidden characters.
- **Sealed.** Contents, paths and notes are encrypted before they go into the database. On your own server, you hold the key. On the hosted instance its operator holds it, and could read your files.
- **Clients:** the `lynxp` CLI with an MCP server, a VS Code extension, a GitHub Action and a documented API.
- **Easy to run:** one small container next to PostgreSQL, for amd64 and arm64. Sign-in by email link, GitHub or Google.

## Quick start

You need Docker with Compose 2.24 or newer.

```sh
mkdir -m 700 lynxprompt && cd lynxprompt &&
curl -fsSL -o compose.yml https://raw.githubusercontent.com/GeiserX/LynxPrompt/main/docker-compose.selfhost.yml &&
curl -fsSL -o compose.trial.yml https://raw.githubusercontent.com/GeiserX/LynxPrompt/main/docker-compose.mailpit.yml &&
(umask 077; cat > .env) <<EOF &&
DB_PASSWORD=$(openssl rand -hex 24)
DB_OWNER_PASSWORD=$(openssl rand -hex 24)
DATA_ENCRYPTION_KEY=$(openssl rand -hex 32)
NEXTAUTH_SECRET=$(openssl rand -hex 32)
NEXTAUTH_URL=http://localhost:3000
TRUSTED_PROXY=0
EOF
docker compose run --rm instance fresh &&
docker compose -f compose.yml -f compose.trial.yml up -d --wait
```

Open http://localhost:3000 and sign in with any email address. The sign-in link arrives in a test mailbox at http://localhost:8025. Copy the line `DATA_ENCRYPTION_KEY` from the file `.env` to a safe place: without it, nobody can read the data again. For real use, follow [Getting started](https://geiserx.github.io/LynxPrompt/getting-started/).

## Documentation

- [Getting started](https://geiserx.github.io/LynxPrompt/getting-started/): Docker Compose, the first admin, updates, how to uninstall, every install channel
- [Kubernetes](https://geiserx.github.io/LynxPrompt/kubernetes/): the Helm chart
- [Configuration](https://geiserx.github.io/LynxPrompt/configuration/): every setting and command
- [Backup and restore](https://geiserx.github.io/LynxPrompt/backup/): the database, the data key, and how to change the key
- [Upgrading](UPGRADING.md): from 4.x to 5
- [Usage](https://geiserx.github.io/LynxPrompt/usage/): the website, the CLI, the VS Code extension and the API
- [Troubleshooting](https://geiserx.github.io/LynxPrompt/troubleshooting/): what the error messages mean, and how to report a bug
- [Development](https://geiserx.github.io/LynxPrompt/development/): local setup, tests, the docs build

## Related projects

| Project | Type | Description |
|---------|------|-------------|
| [lynxprompt-vscode](https://github.com/GeiserX/lynxprompt-vscode) | VS Code extension | Pull, push and compare items without leaving the editor |
| [homebrew-lynxprompt](https://github.com/GeiserX/homebrew-lynxprompt) | Homebrew tap | `brew install GeiserX/lynxprompt/lynxprompt` on macOS and Linux |
| [lynxprompt-action](https://github.com/GeiserX/lynxprompt-action) | GitHub Action | Check agent files in CI, and compare them with a server |

## Useful tools & discounts

If you are self-hosting LynxPrompt for yourself or your team, these tools and discounts pair well with it:

- **[Hostinger VPS](https://www.hostinger.com/vps-hosting?REFERRALCODE=ZETQINFOOMAB)** — a VPS to run LynxPrompt and its PostgreSQL with Docker Compose; **up to 20% off** your first 12+ month plan for new customers with code `ZETQINFOOMAB`.
- **[Railway](https://railway.com?referralCode=QfZlHJ)** — run the Docker image as a managed service, with no server to look after; **$20 credit** when you upgrade to a paid plan.
- **[Better Stack](https://betterstack.com/?ref=b-kcns)** — uptime monitoring and alerts for your instance's `/api/health` endpoint.
- **[CashPilot](https://github.com/GeiserX/CashPilot)** — another project by the same author: a self-hosted dashboard that puts idle homelab hardware to work.
- More tools and discounts across GeiserX projects: **[geiserx.github.io/referrals](https://geiserx.github.io/referrals/)**.

<sub>Some links above are affiliate links — if you use them, the author may earn a small commission at no extra cost to you, which helps keep LynxPrompt maintained. Direct support: [GitHub Sponsors](https://github.com/sponsors/geiserx) · [Buy Me a Coffee](https://www.buymeacoffee.com/geiser).</sub>

## License

[AGPL-3.0-or-later](https://github.com/GeiserX/LynxPrompt/blob/main/LICENSE)
