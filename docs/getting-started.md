# Getting started

LynxPrompt is one container next to PostgreSQL. You need Docker with Compose 2.24 or newer. The image runs on amd64 and arm64.

Coming from LynxPrompt 4.x? Follow [the upgrade guide](https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md) instead. For Kubernetes there is [a page of its own](kubernetes.md).

## Install

Make a folder that only you can open. It gets the compose file and `.env` with your settings.

```sh
mkdir -m 700 lynxprompt && cd lynxprompt &&
curl -fsSL -o compose.yml https://raw.githubusercontent.com/GeiserX/LynxPrompt/main/docker-compose.selfhost.yml &&
(umask 077; cat > .env) <<EOF
DB_PASSWORD=$(openssl rand -hex 24)
DB_OWNER_PASSWORD=$(openssl rand -hex 24)
DATA_ENCRYPTION_KEY=$(openssl rand -hex 32)
NEXTAUTH_SECRET=$(openssl rand -hex 32)
NEXTAUTH_URL=http://localhost:3000
TRUSTED_PROXY=0
EOF
```

**Copy `DATA_ENCRYPTION_KEY` to a safe place now**, such as your password manager. The contents in the database are sealed with it. If you lose it, nobody can read them again, and no backup helps.

Now choose how people sign in. The server needs at least one way:

- **For real use**, write your mail server into `.env`, or GitHub or Google: see [Sign-in](configuration.md#sign-in).
- **To try it out**, skip that. A mailbox on your own machine can catch the sign-in links.

Make the database ready, once:

```sh
docker compose run --rm instance fresh
```

Then start the server:

```sh
docker compose up -d --wait
```

Or start it with the try-out mailbox, and read the mail at <http://localhost:8025>:

```sh
curl -fsSL -o compose.trial.yml https://raw.githubusercontent.com/GeiserX/LynxPrompt/main/docker-compose.mailpit.yml &&
docker compose -f compose.yml -f compose.trial.yml up -d --wait
```

The mailbox counts only while a command names its file. The plain start command goes back to your own settings.

Open <http://localhost:3000> and sign in with your address. If the start fails, `docker compose logs lynxprompt` says why. [Troubleshooting](troubleshooting.md) has the messages.

## Become the admin

Sign in once. Then write your address into `.env` and start again:

```sh
echo 'SUPERADMIN_EMAIL=you@example.com' >> .env &&
docker compose up -d --wait
```

With the try-out mailbox, use its start command instead of the second line.

An admin decides who may publish, and whether new people can make an account.

## Open it to others

1. Put a reverse proxy with HTTPS in front, such as Caddy, nginx or Traefik. nginx needs [one line](configuration.md#behind-a-proxy) that the others do not.
2. Set `NEXTAUTH_URL` in `.env` to the address that people open, such as `https://prompts.example.com`.
3. Set `TRUSTED_PROXY` to the number of proxies in front, usually `1`. [Behind a proxy](configuration.md#behind-a-proxy) says why the number matters.
4. Run `docker compose up -d --wait --remove-orphans`. This also removes the try-out mailbox.

The server listens on `127.0.0.1:3000`, so only this machine reaches it. A proxy on another machine needs `LISTEN=0.0.0.0:3000`. Then make sure that people cannot reach that port around the proxy.

Set up [a backup](backup.md) before you store anything that you need.

## Update

Make [a backup](backup.md) first. Change the version of `drumsergio/lynxprompt` in `compose.yml`, or download the file again. Then:

```sh
docker compose stop lynxprompt &&
docker compose run --rm instance migrate &&
docker compose up -d --wait
```

`migrate` brings the tables to the new version. When it stops, it has changed nothing and says why, and the server stays stopped. The server never changes tables by itself. It does not start on tables of another version, so do not go back to an older image after an update.

## Install the other parts

| What | Channel | Command or link |
|---|---|---|
| Server | Docker Hub | `drumsergio/lynxprompt` ([versions](https://hub.docker.com/r/drumsergio/lynxprompt/tags)) |
| Server | Helm | `helm repo add lynxprompt https://geiserx.github.io/LynxPrompt` |
| Server | Hosted instance | [lynxprompt.com](https://lynxprompt.com), no install |
| CLI `lynxp` | npm | `npm install -g lynxprompt` |
| CLI `lynxp` | Homebrew (macOS, Linux) | `brew install GeiserX/lynxprompt/lynxprompt` |
| CLI `lynxp` | Chocolatey (Windows) | `choco install lynxprompt` |
| CLI `lynxp` | AUR (Arch) | [`lynxprompt`](https://aur.archlinux.org/packages/lynxprompt) |
| CLI `lynxp` | Snap | `snap install lynxprompt` |
| CLI `lynxp` | Binaries | attached to each [release](https://github.com/GeiserX/LynxPrompt/releases) |
| VS Code | Marketplace | [`LynxPrompt.lynxprompt`](https://marketplace.visualstudio.com/items?itemName=LynxPrompt.lynxprompt) |
| CI | GitHub Action | [lynxprompt-action](https://github.com/GeiserX/lynxprompt-action) |

The CLI talks to the hosted instance at `https://lynxprompt.com` until you name your own server. [Usage](usage.md) has the commands.
