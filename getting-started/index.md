# Getting started

LynxPrompt is one container next to PostgreSQL. You need Docker with Compose 2.24 or newer. The image runs on amd64 and arm64.

Coming from LynxPrompt 4.x? Follow [the upgrade guide](<https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md>) instead. For Kubernetes, see [its own page](<https://geiserx.github.io/LynxPrompt/kubernetes/index.md>).

## Install

This makes a folder that only you can open, with the compose file and a `.env` for your settings:

```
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

Now choose how people sign in. Set up at least one way:

- **For real use**, add your mail server, GitHub or Google to `.env`. [Sign-in](<https://geiserx.github.io/LynxPrompt/configuration/index.md#sign-in>) lists the settings.
- **To try it out**, skip this. A test mailbox on your own machine can catch the sign-in links.

Prepare the database. You do this once:

```
docker compose run --rm instance fresh
```

Then start the server with **one** of these two commands. With your own mail server, GitHub or Google:

```
docker compose up -d --wait
```

To try it out with the test mailbox, where you read the mail at [http://localhost:8025](<http://localhost:8025>):

```
curl -fsSL -o compose.trial.yml https://raw.githubusercontent.com/GeiserX/LynxPrompt/main/docker-compose.mailpit.yml &&
docker compose -f compose.yml -f compose.trial.yml up -d --wait
```

While the mailbox runs, other `docker compose` commands warn about "orphan containers". They mean the mailbox, and `--remove-orphans` would remove it.

The server uses the test mailbox only when the start command names its file. A plain `docker compose up -d --wait` goes back to your own settings, also at the end of a longer block on these pages. If nobody can sign in after that, run the start command of the test mailbox again.

Open [http://localhost:3000](<http://localhost:3000>) and sign in with your email address. If the start fails, `docker compose logs lynxprompt` says why. [Troubleshooting](<https://geiserx.github.io/LynxPrompt/troubleshooting/index.md>) explains the messages.

## Become the admin

Sign in once. Then add your email address to `.env` and start again:

```
echo 'SUPERADMIN_EMAIL=you@example.com' >> .env &&
docker compose up -d --wait
```

With the test mailbox, the second line is `docker compose -f compose.yml -f compose.trial.yml up -d --wait`.

An admin decides who can publish, and whether new people can create an account.

## Open it to others

1. Put a reverse proxy with HTTPS in front, such as Caddy, nginx or Traefik. nginx needs [one line](<https://geiserx.github.io/LynxPrompt/configuration/index.md#behind-a-proxy>) that the others do not. In a home network, plain `http://` works too. But then others in that network can read what goes by, sign-ins included, and the Copy buttons do not work.
2. Set `NEXTAUTH_URL` in `.env` to the address that people open, such as `https://prompts.example.com`.
3. Set `TRUSTED_PROXY` to the number of proxies in front, usually `1`. [Behind a proxy](<https://geiserx.github.io/LynxPrompt/configuration/index.md#behind-a-proxy>) says why the number matters.
4. Run `docker compose up -d --wait --remove-orphans`. This also removes the test mailbox.

The server listens on `127.0.0.1:3000`, so only this machine reaches it. A proxy on another machine needs `LISTEN=0.0.0.0:3000`. Then make sure that people cannot reach that port around the proxy.

Set up [a backup](<https://geiserx.github.io/LynxPrompt/backup/index.md>) before you store anything that you need.

## Update

Make [a backup](<https://geiserx.github.io/LynxPrompt/backup/index.md>) first. Change the version of `drumsergio/lynxprompt` in `compose.yml`, or download the file again. Then:

```
docker compose stop lynxprompt &&
docker compose run --rm instance migrate &&
docker compose up -d --wait
```

`migrate` updates the tables to the new version, and prints the names of the changes. An empty list, `"migrated": []`, means that the tables were right already. If it fails, it says why and changes nothing, and the server stays stopped. `docker compose images` shows the version that you have now.

The server never changes tables by itself, and it does not start on the tables of another version. So do not only put the older image back. **To go back to the old version**, use the backup from before the update: put the old version into `compose.yml`, delete the database with the command in [Uninstall](<#uninstall>), and [restore](<https://geiserx.github.io/LynxPrompt/backup/index.md#restore>). What people saved after that backup is lost.

## Stop and start

This stops the server and its database. Everything that people saved stays:

```
docker compose stop
```

To start again, use your start command from [Install](<#install>). If you do not stop it, LynxPrompt also starts again with Docker, for example after a restart of the machine.

The test mailbox does neither. To stop it too, run `docker compose -f compose.yml -f compose.trial.yml stop`. After a restart of the machine, run its start command.

## Uninstall

This removes the server, its database and the test mailbox. **It deletes every account and item of LynxPrompt 5 on this machine.** If you may want them back, make [a backup](<https://geiserx.github.io/LynxPrompt/backup/index.md>) first. Run it in the folder with `compose.yml`:

```
docker compose --profile instance down --volumes --remove-orphans
```

The images stay. `--rmi all` at the end of the command removes those of the server and its database too. Then delete the folder. If you want to keep a backup, first move the dump and [all other files that a restore needs](<https://geiserx.github.io/LynxPrompt/backup/index.md>) out of it.

## Install the other parts

| What | Channel | Command or link |
| --- | --- | --- |
| Server | Docker Hub | `drumsergio/lynxprompt` ([versions](<https://hub.docker.com/r/drumsergio/lynxprompt/tags>)) |
| Server | Helm | `helm repo add lynxprompt https://geiserx.github.io/LynxPrompt` |
| Server | Hosted instance | [lynxprompt.com](<https://lynxprompt.com>), no install |
| CLI `lynxp` | npm | `npm install -g lynxprompt` |
| CLI `lynxp` | Homebrew (macOS, Linux) | `brew install GeiserX/lynxprompt/lynxprompt` |
| CLI `lynxp` | Chocolatey (Windows) | `choco install lynxprompt` |
| CLI `lynxp` | AUR (Arch) | [`lynxprompt`](<https://aur.archlinux.org/packages/lynxprompt>) |
| CLI, as `lynxprompt` | Snap | `snap install lynxprompt` |
| CLI, as `lynxprompt` | Binaries | attached to each [release](<https://github.com/GeiserX/LynxPrompt/releases>) |
| VS Code | Marketplace | [`LynxPrompt.lynxprompt`](<https://marketplace.visualstudio.com/items?itemName=LynxPrompt.lynxprompt>) |
| CI | GitHub Action | [lynxprompt-action](<https://github.com/GeiserX/lynxprompt-action>) |

The CLI talks to the hosted instance at `https://lynxprompt.com` until you name your own server. [Usage](<https://geiserx.github.io/LynxPrompt/usage/index.md>) has the commands.
