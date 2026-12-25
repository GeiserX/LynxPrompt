# Upgrading

For an update inside version 5, see [Update](docs/getting-started.md#update).

## 5.0

Version 5 is a new installation next to your 4.x one. You copy the data over once. Your 4.x installation and its databases do not change, so you can go back at any time.

**Do not raise the version in your 4.x compose file or Helm release.** Nothing would be lost, but the server would not start.

### What changes

- **One database instead of four.** The contents in it are sealed with `DATA_ENCRYPTION_KEY`. Without that key they are lost, so it belongs in your [backup plan](docs/backup.md).
- **Everyone signs in again**, by mail link, GitHub or Google. Passkeys, SSO and passwords are gone. Tokens for programs keep working, and so do old links to items.
- **The API and the CLI are new.** The API of 4.x answers 410. Update `lynxp`, the editor extension and the GitHub Action after the server.
- **These parts are gone:** the wizards, teams, the blog, the support forum, favourites, public profiles, uploads and federation. The import puts what they held into export files, for each person and for you.
- **Tables change only when you say so**, with a command. The server never does it by itself.
- **The settings are fewer.** [Configuration](docs/configuration.md) lists them. `ADMIN_EMAIL` is now `SUPERADMIN_EMAIL`, `ENABLE_USER_REGISTRATION` is now `ALLOW_SIGNUP`, `PORT` is now `LISTEN`, and `APP_URL` is now `NEXTAUTH_URL`.
- **The Helm chart 1.0 has new values**, and refuses to replace a release of chart 0.x.

### Before you start

- Update 4.x to its last release first: 4.1.0. The import takes no older one.
- You need free space for a second copy of your databases and uploads.
- 4.x is closed from step 2 until step 5. For a small installation that is a few minutes. You can do steps 1 to 4 as a rehearsal and start 4.x again.

These commands are for the compose file of 4.x, `docker-compose.selfhost.yml`. For another setup see [Other 4.x setups](#other-4x-setups).

### 1. Prepare the new folder

4.x keeps running. Set `OLD` to the folder with your 4.x compose file:

```sh
OLD=$HOME/lynxprompt
NEW=$HOME/lynxprompt5
mkdir -m 700 "$NEW" && cd "$NEW" && mkdir copy
curl -fsSL -o compose.yml https://raw.githubusercontent.com/GeiserX/LynxPrompt/main/docker-compose.selfhost.yml
curl -fsSL -o compose.upgrade.yml https://raw.githubusercontent.com/GeiserX/LynxPrompt/main/docker-compose.upgrade.yml
[ -e .env ] || cat > .env <<EOF
DB_PASSWORD=$(openssl rand -hex 24)
DATA_ENCRYPTION_KEY=$(openssl rand -hex 32)
NEXTAUTH_SECRET=$(openssl rand -hex 32)
NEXTAUTH_URL=
TRUSTED_PROXY=
IMPORT_OLD_SIGN_IN=
IMPORT_NEW_SIGN_IN=
IMPORT_OLD_SIGN_UP=
IMPORT_BLOG_URL=absent
IMPORT_SUPPORT_URL=absent
EOF
```

**Copy `DATA_ENCRYPTION_KEY` to a safe place now.** Then open the new `.env` and fill in the empty lines:

| Setting | Value |
|---|---|
| `NEXTAUTH_URL` | `APP_URL` of 4.x |
| `TRUSTED_PROXY` | The same as in 4.x, and `0` when no proxy is in front ([why](docs/configuration.md#behind-a-proxy)) |
| `IMPORT_OLD_SIGN_IN` | How people signed in to 4.x, with commas: `mail`, `github`, `google`, `sso`. Without a setting for it, 4.x offered `mail` |
| `IMPORT_NEW_SIGN_IN` | How they will sign in now: `mail`, `github`, `google` |
| `IMPORT_OLD_SIGN_UP` | `closed` when 4.x had `ENABLE_USER_REGISTRATION=false`, otherwise `open` |
| `IMPORT_BLOG_URL`, `IMPORT_SUPPORT_URL` | Leave `absent`, or remove the line when 4.x ever had `ENABLE_BLOG=true` or `ENABLE_SUPPORT_FORUM=true` |

Copy your `SMTP_`, `GITHUB_`, `GOOGLE_`, `ENABLE_GITHUB_OAUTH` and `ENABLE_GOOGLE_OAUTH` lines from the old `.env` too.

### 2. Freeze 4.x

From here on nobody can write to 4.x. Version 5 notes this time.

```sh
docker compose -f "$OLD/docker-compose.selfhost.yml" stop lynxprompt
echo "IMPORT_CUTOVER_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> .env
```

### 3. Copy

```sh
docker compose -f "$OLD/docker-compose.selfhost.yml" exec -T postgres pg_dump -U lynxprompt -Fc lynxprompt > copy/app.dump
docker compose -f "$OLD/docker-compose.selfhost.yml" exec -T postgres pg_dump -U lynxprompt -Fc lynxprompt_users > copy/users.dump
docker compose -f "$OLD/docker-compose.selfhost.yml" cp lynxprompt:/data/uploads copy/uploads
docker compose -f "$OLD/docker-compose.selfhost.yml" stop
```

If you removed a line for the blog or the support forum in step 1, copy these databases too, as `copy/blog.dump` and `copy/support.dump`. Their names are `lynxprompt_blog` and `lynxprompt_support`.

### 4. Import and compare

```sh
docker compose -f compose.yml -f compose.upgrade.yml run --rm instance import
```

This loads the dumps into a throwaway PostgreSQL and checks them. Then it writes the new database, reads everything again and compares each record. Only when all of it fits, it opens the new database and prints `"ready": true` with a report of counts.

When it stops, it says why, and the new server does not start on that database:

- **`sign_in_lost`** lists accounts that cannot sign in any more, such as people who only had a passkey and no address. Offer another way in `IMPORT_NEW_SIGN_IN`, or accept it: set `IMPORT_ACCEPT_LOST` to exactly that number. Then run the command again.
- **`upgrade_first`**: 4.x is not on 4.1.0. Start 4.x again, update it, and begin again at step 2.
- **A message about a file in `copy`**: make that copy again, and run the command again.
- **Another reason**: [Import from 4.x](src/server/README.md#import-from-4x) explains the others.
- **An interrupted run, `comparison_failed`, or `This database has rows`**: throw the new installation away and run the command again. This removes only what version 5 has made. **Never do this after you opened version 5 in step 5**:

    ```sh
    docker compose -f compose.yml -f compose.upgrade.yml --profile instance down --volumes
    ```

### 5. Open version 5

```sh
docker compose up -d --wait
```

Sign in, open an item, and read a collection. Then tell people to sign in again and to update `lynxp`.

### 6. Save the exports, and tidy up

The import wrote what version 5 has no place for into export files: `owners/<account id>.zip` for each person, `operator.zip` for you, and `ids.json` with the ids behind every count. An export can hold secrets that a person saved in a text. Take the files out, and remove the throwaway database:

```sh
docker compose -f compose.yml -f compose.upgrade.yml run --rm -T --no-deps --entrypoint tar instance -cC /data/export . > exports.tar
docker compose -f compose.yml -f compose.upgrade.yml rm --stop --force old-postgres old-copy
docker volume rm lynxprompt5_old lynxprompt5_export
```

Remove the lines that start with `IMPORT_` from `.env`. Hand each person their export. After 14 days, when nobody misses anything, delete `copy`, `exports.tar` and the 4.x installation. All three hold the data without the seal.

### Go back to 4.x

```sh
docker compose -f "$NEW/compose.yml" stop
docker compose -f "$OLD/docker-compose.selfhost.yml" start
```

4.x goes on where it stopped in step 2. What people saved in version 5 since then stays in version 5, and does not come over. So go back soon, or not at all.

### Other 4.x setups

The import needs dumps in `copy` with these names. How you make them does not matter: `pg_dump -Fc` of each database, while 4.x is stopped.

| File | Database |
|---|---|
| `copy/users.dump` | The one of `DATABASE_URL_USERS` or `DB_USERS_NAME`. Always needed |
| `copy/app.dump` | The one of `DATABASE_URL_APP` or `DB_APP_NAME`. Always needed |
| `copy/blog.dump`, `copy/support.dump` | The ones of the blog and the support forum, when 4.x ever had them |
| `copy/uploads` | The folder `/data/uploads`. Without one, set `IMPORT_UPLOADS=absent` |

**The compose file with four PostgreSQL containers** (`docker-compose.yml` of 4.x). It has all four databases, so remove both `absent` lines from the new `.env`. Then, instead of steps 2 and 3:

```sh
docker compose -f "$OLD/docker-compose.yml" stop app
echo "IMPORT_CUTOVER_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> .env
for name in app users blog support; do
  docker compose -f "$OLD/docker-compose.yml" exec -T "postgres-$name" pg_dump -U "lynxprompt_$name" -Fc "lynxprompt_$name" > "copy/$name.dump"
done
docker compose -f "$OLD/docker-compose.yml" cp app:/data/uploads copy/uploads
docker compose -f "$OLD/docker-compose.yml" stop
```

A blog or support database that 4.x never filled makes the import stop with `source_unreachable`. Delete its dump and write its `absent` line back.

**Helm:** see [From chart 0.x](docs/kubernetes.md#from-chart-0x).
