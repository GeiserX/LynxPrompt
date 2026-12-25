# Upgrading

For an update inside version 5, see [Update](docs/getting-started.md#update).

## 5.0

Version 5 is a new installation next to your 4.x one. You copy the data over once. The data of 4.x does not change, so you can always [go back](#go-back-to-4x) to it.

**Do not raise the version in your 4.x compose file or Helm release.** Nothing would be lost, but the server would not start.

### What changes

- **One database instead of four.** The contents in it are sealed with `DATA_ENCRYPTION_KEY`. Without that key they are lost, so it belongs in your [backup plan](docs/backup.md).
- **Everyone signs in again**, by mail link, GitHub or Google. Passkeys, SSO and passwords are gone. Tokens for programs keep working, and so do old links to items.
- **The API and the CLI are new.** The API of 4.x answers 410. Update `lynxp`, the editor extension and the GitHub Action after the server.
- **These parts of 4.x have no successor:** the wizards, the blueprint pages, teams, the blog, the support forum, public profiles, favourites, uploads and federation. The blueprints themselves come over as items. The import puts the rest into export files, for each person and for you. When people still need one of these parts, stay on 4.x for now.
- **Tables change only when you say so**, with a command. The server never does it by itself.
- **The settings are fewer.** [Configuration](docs/configuration.md) lists them. `ADMIN_EMAIL` is now `SUPERADMIN_EMAIL`, `PORT` is now `LISTEN`, and `APP_URL` is now `NEXTAUTH_URL`. `ALLOW_SIGNUP` takes the place of `ENABLE_USER_REGISTRATION`, and only `false` closes the sign-up.
- **The Helm chart 1.0 has new values**, and refuses to replace a release of chart 0.x.

### Check your settings

Version 5 checks these when it starts, and ends with a message when one is not right:

| When you use | Then |
|---|---|
| `ENABLE_TURNSTILE=true` | Set `NEXT_PUBLIC_TURNSTILE_SITE_KEY` too, next to `TURNSTILE_SECRET_KEY` |
| `TERMS_VERSION` or `PRIVACY_VERSION` | Set `TERMS_FILE` or `PRIVACY_FILE` too, with [your text](docs/configuration.md#the-website). The texts of 4.x are not in the image any more |
| `DB_SSL=true` | Take `sslmode` and every other parameter that begins with `ssl` out of `DATABASE_URL` and `DATABASE_OWNER_URL` |

**With Umami** the settings stay as they are. The website does not load the script any more, and the browser of a visitor sends each visit to `api/send` in the folder of `UMAMI_SCRIPT_URL`. So a proxy or firewall in front of Umami must let `api/send` through, with `POST` and `OPTIONS`. Visits go there also when your Umami names another address in `COLLECT_API_HOST` or `COLLECT_API_ENDPOINT`.

**A container with a read-only file system** needs a writable `/data/tmp`, or `TMPDIR` with another folder. The compose file and the chart have it. Without it the server starts, but a large export fails.

**A PostgreSQL of your own** needs two logins, one for the server and one for the commands. [The database and the disk](docs/configuration.md#the-database-and-the-disk) explains them. The commands and the server refuse a server login that may do more than read and write rows. Look at these three before you start:

- **PostgreSQL 14 or older, and `?schema=` in the addresses.** There everyone may make tables in `public`. As a superuser, run this in the database of version 5:

    ```sql
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    ```

- **`ALTER DEFAULT PRIVILEGES` that names the server login.** Take it back with the same statement, with `REVOKE` and `FROM` in place of `GRANT` and `TO`. The commands give the login all that it needs.
- **A provider that opened protected functions to everyone.** PostgreSQL keeps some of its own functions from normal logins, and a provider can give them to `PUBLIC`. This lists them:

    ```sql
    SELECT p.oid::regprocedure
    FROM pg_init_privs i
    JOIN pg_proc p ON i.classoid = 'pg_proc'::regclass AND p.oid = i.objoid,
      aclexplode(p.proacl) x
    WHERE p.pronamespace = 'pg_catalog'::regnamespace AND x.grantee = 0
      AND NOT EXISTS (SELECT FROM aclexplode(i.initprivs) y WHERE y.grantee = 0);
    ```

    Run `REVOKE EXECUTE ON FUNCTION <function> FROM PUBLIC;` for each of them. If your provider does not allow that, use another PostgreSQL, such as the one in the compose file.

### Before you start

- Update 4.x to its last release first: 4.1.0. The import takes no older one.
- Make a backup of 4.x as you always do, before that update. Step 2 makes one more, with 4.x stopped.
- Look at the free space. Until step 5 you need about five times the size of your 4.x databases, and three times that of your uploads. Half of it is in the new folder, and half where Docker keeps its volumes.
- 4.x is closed from step 2 until step 4. For a small installation that is a few minutes.

These commands are for the compose file of 4.x, `docker-compose.selfhost.yml`. For another setup see [Other 4.x setups](#other-4x-setups). In each block, a command runs only when the one before it went well. So when a block stops, solve that first, and run the whole block again.

### 1. Prepare the new folder

4.x keeps running. Set `OLD` to the folder with your 4.x compose file. In a new terminal, run this block again:

```sh
OLD=$HOME/lynxprompt
NEW=$HOME/lynxprompt5
old() { docker compose -f "$OLD/docker-compose.selfhost.yml" "$@"; }
umask 077
mkdir -p "$NEW" && cd "$NEW"
```

Then make the new files, once:

```sh
[ ! -e .env ] &&
VOLUMES=$(docker volume ls --quiet) &&
! echo "$VOLUMES" | grep -x lynxprompt5-pgdata &&
curl -fsSL -o compose.yml https://raw.githubusercontent.com/GeiserX/LynxPrompt/main/docker-compose.selfhost.yml &&
curl -fsSL -o compose.upgrade.yml https://raw.githubusercontent.com/GeiserX/LynxPrompt/main/docker-compose.upgrade.yml &&
cat > .env <<EOF
DB_PASSWORD=$(openssl rand -hex 24)
DB_OWNER_PASSWORD=$(openssl rand -hex 24)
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

**When the block prints `lynxprompt5-pgdata` and stops**, this machine already has a database of version 5. Do not go on when somebody uses it. If it was only a try, delete it with `docker volume rm lynxprompt5-pgdata`. Docker may answer that a container uses it. Then run `docker rm --force` with the id of that container first. Run the block again after that.

**Copy `DATA_ENCRYPTION_KEY` to a safe place now.** Then open the new `.env` and fill in the empty lines:

| Setting | Value |
|---|---|
| `NEXTAUTH_URL` | `APP_URL` of 4.x |
| `TRUSTED_PROXY` | The same as in 4.x, and `0` when no proxy is in front ([why](docs/configuration.md#behind-a-proxy)) |
| `IMPORT_OLD_SIGN_IN` | How people signed in to 4.x, with commas: `mail`, `github`, `google`, `sso` |
| `IMPORT_NEW_SIGN_IN` | How they will sign in now: `mail`, `github`, `google` |
| `IMPORT_OLD_SIGN_UP` | `open` or `closed`: could a new person make an account in 4.x? |
| `IMPORT_BLOG_URL`, `IMPORT_SUPPORT_URL` | Leave `absent`, or remove the line when 4.x ever had `ENABLE_BLOG` or `ENABLE_SUPPORT_FORUM` on |

A switch of 4.x was on with `true` or `1`, and off with any other value, such as `0`. Without a value, `ENABLE_EMAIL_AUTH` (`mail`) and `ENABLE_USER_REGISTRATION` (sign-up) were on, and all others off.

Every way in `IMPORT_NEW_SIGN_IN` needs its own lines in the new `.env`. Copy them from the old one, or see [Sign-in](docs/configuration.md#sign-in):

- `mail`: the `SMTP_` lines. Without `mail`, leave them out.
- `github` and `google`: `ENABLE_GITHUB_OAUTH=true` or `ENABLE_GOOGLE_OAUTH=true`, and the lines with the id and the secret.

### 2. Freeze 4.x and copy it

From here on nobody can write to 4.x. Version 5 notes this time.

```sh
old stop lynxprompt &&
STOPPED=$(old ps --status exited --quiet lynxprompt) &&
echo "$STOPPED" | grep . &&
old up -d --wait postgres &&
echo "IMPORT_CUTOVER_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> .env &&
rm -rf copy && mkdir copy &&
old exec -T postgres pg_dump -U lynxprompt -Fc lynxprompt > copy/app.dump &&
old exec -T postgres pg_dump -U lynxprompt -Fc lynxprompt_users > copy/users.dump &&
old cp lynxprompt:/data/uploads copy/part &&
mv copy/part copy/uploads
```

The block prints the id of the container that it stopped. **When it prints no id and stops**, 4.x still runs under another project name. `docker compose ls --all` shows the name. Write `docker compose -p <name>` into the function `old` of step 1, and begin this step again.

Only if you removed a line for the blog or the support forum in step 1, copy that database too:

```sh
old exec -T postgres pg_dump -U lynxprompt -Fc lynxprompt_blog > copy/blog.dump
```

```sh
old exec -T postgres pg_dump -U lynxprompt -Fc lynxprompt_support > copy/support.dump
```

Then stop the database of 4.x too:

```sh
old stop
```

**The folder `copy` is now a complete backup of 4.x**, with its databases and its uploads. Copy it to another machine, and keep the `.env` of 4.x with it. Both are readable for whoever has them.

### 3. Import and compare

```sh
docker compose -f compose.yml -f compose.upgrade.yml run --rm instance import
```

This loads the dumps into a throwaway PostgreSQL and checks them. Then it writes the new database, reads everything again and compares each record. Only when all of it fits, it opens the new database and prints `"ready": true` with a report of counts.

When it stops, it says why, and the new server does not start on that database:

- **`sign_in_lost`** lists accounts that cannot sign in any more, such as people who only had a passkey and no address. Offer another way in `IMPORT_NEW_SIGN_IN`, or accept it: set `IMPORT_ACCEPT_LOST` to exactly that number. Then run the command again.
- **`upgrade_first`**: 4.x is not on 4.1.0. Start 4.x again, update it, and begin again at step 2.
- **A message about a file in `copy`**: do step 2 again, then this one.
- **An interrupted run, `comparison_failed`, `export_folder`, or `This database has rows`**: run this block, and then the import again. It throws the new installation away, but only when its import did not finish:

    ```sh
    docker compose -f compose.yml -f compose.upgrade.yml --profile instance down --remove-orphans &&
    docker compose up -d --wait postgres &&
    FINISHED=$(docker compose exec -T postgres psql -U lynxprompt -tAc 'SELECT count("readyAt") FROM "Instance"') &&
    [ "$FINISHED" = 0 ] &&
    docker compose rm --stop --force postgres &&
    docker volume rm --force lynxprompt5-old lynxprompt5-export &&
    docker volume rm --force lynxprompt5-pgdata lynxprompt5-tmp
    ```

    It ends an import that still runs before it looks. When it stops without an error, **the import had finished** and only its report was lost. Keep it, and go on with step 4. When it says that `"Instance"` does not exist, there is nothing to throw away. When it says that a volume is in use, somebody has started an import again, and the new database stays.
- **Another reason**: [Import from 4.x](src/server/README.md#import-from-4x) explains the others.

### 4. Open version 5

This shows the ways to sign in that `.env` has, and starts the server when there is one:

```sh
grep -E '^(SMTP_HOST=.|ENABLE_(GITHUB|GOOGLE)_OAUTH="?(true|1))' .env &&
docker compose up -d --wait
```

Sign in, open an item, and read a collection. Then tell people to sign in again and to update `lynxp`.

**Make the first [backup of version 5](docs/backup.md#back-up) now, and then one every day.** No backup of 4.x has what people save from here on. Keep `DATA_ENCRYPTION_KEY` in another place than the dumps.

### 5. Save the exports, and tidy up

The import wrote what version 5 has no place for into export files: `owners/<account id>.zip` for each person, `operator.zip` for you, and `ids.json` with the ids behind every count. An export can hold secrets that a person saved in a text. Take the files out, and remove the throwaway database:

```sh
docker compose -f compose.yml -f compose.upgrade.yml run --rm -T --no-deps --entrypoint tar instance -cC /data/export . > exports.part &&
tar -tf exports.part ./4.x/ids.json &&
mv exports.part exports.tar &&
docker compose -f compose.yml -f compose.upgrade.yml rm --stop --force old-postgres old-copy &&
docker volume rm lynxprompt5-old lynxprompt5-export
```

Remove the lines that start with `IMPORT_` from `.env`. Hand each person their export. After 14 days, when nobody misses anything, delete `copy`, `exports.tar` and the 4.x installation. All three hold the data without the seal.

### Go back to 4.x

```sh
docker compose -f "$NEW/compose.yml" stop &&
old up -d
```

4.x goes on where it stopped in step 2. **What people saved in version 5 does not come along.** So once others use version 5, solve a problem there instead of going back.

To begin again later, throw version 5 away, **with all that people saved in it**, and do steps 2 to 5 again:

```sh
docker compose -f compose.yml -f compose.upgrade.yml --profile instance down --volumes
```

### Other 4.x setups

The import needs dumps in `copy` with these names. How you make them does not matter: `pg_dump -Fc` of each database, while 4.x is stopped.

| File | Database |
|---|---|
| `copy/users.dump` | The one of `DATABASE_URL_USERS` or `DB_USERS_NAME`. Always needed |
| `copy/app.dump` | The one of `DATABASE_URL_APP` or `DB_APP_NAME`. Always needed |
| `copy/blog.dump`, `copy/support.dump` | The ones of the blog and the support forum, when 4.x ever had them |
| `copy/uploads` | The folder `/data/uploads`. Without one, run `mkdir -m 755 copy/uploads` and set `IMPORT_UPLOADS=absent` |

**The compose file with four PostgreSQL containers** (`docker-compose.yml` of 4.x). It has all four databases, so remove both `absent` lines from the new `.env`. Name this file in the block of step 1:

```sh
old() { docker compose -f "$OLD/docker-compose.yml" "$@"; }
```

This block takes the place of the first three in step 2:

```sh
old stop app &&
STOPPED=$(old ps --status exited --quiet app) &&
echo "$STOPPED" | grep . &&
old up -d --wait postgres-app postgres-users postgres-blog postgres-support &&
echo "IMPORT_CUTOVER_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> .env &&
rm -rf copy && mkdir copy &&
(for name in app users blog support; do
  old exec -T "postgres-$name" pg_dump -U "lynxprompt_$name" -Fc "lynxprompt_$name" > "copy/$name.dump" || exit 1
done) &&
old cp app:/data/uploads copy/part &&
mv copy/part copy/uploads
```

A blog or support database that 4.x never filled makes the import stop with `source_unreachable`. Delete its dump and write its `absent` line back.

**Helm:** see [From chart 0.x](docs/kubernetes.md#from-chart-0x).
