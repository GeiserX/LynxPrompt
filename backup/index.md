# Backup and restore

You need two things to get every account and item back. Keep them in two different places:

1. **A dump of the database.** It holds all accounts, items and versions. The contents in it are sealed.
2. **`DATA_ENCRYPTION_KEY`** from `.env`. It opens the contents. Without it, nobody can read the contents of a dump. Anyone who has both can read everything.

The dump does not hold your settings. So copy these files too, each time you change them. Keep them with the key, not with the dumps:

- `compose.yml` and `.env`, which holds the key and your other secrets,
- `compose.override.yml` and the folder `legal`, if you [made them](<https://geiserx.github.io/LynxPrompt/configuration/index.md#the-website>), and every other file that you added.

There is nothing else to save: LynxPrompt keeps no uploads, and the volume `tmp` holds only temporary files.

The commands here use the service names of our compose file: `postgres`, `lynxprompt` and `instance`. If yours has other names, use those. If you try LynxPrompt out with the test mailbox, run [its start command](<https://geiserx.github.io/LynxPrompt/getting-started/index.md#install>) after every block that starts the server.

## Back up

The server can keep running.

```
(umask 077; docker compose exec -T postgres pg_dump -U lynxprompt -Fc lynxprompt > lynxprompt.dump)
```

Run it every day, and copy the file to another machine. If the command fails, the file is not a backup. So check the exit code in your script.

## Restore

This puts a dump into a new, empty installation. Put `lynxprompt.dump` into one folder with the files of the old one: `compose.yml`, `.env` with **the same `DATA_ENCRYPTION_KEY`**, and `compose.override.yml` and `legal` if you had them. The version in `compose.yml` is the one that made the dump, or a newer one.

If you have only the key and the dump, make a new folder with the first block of [Install](<https://geiserx.github.io/LynxPrompt/getting-started/index.md#install>), and put the old key into its `.env`. The passwords and `NEXTAUTH_SECRET` can be new. Set up the sign-in again.

The last line of this block opens the site, also for people whose access was ended after the backup. If that matters, read [End all sign-ins](<#end-all-sign-ins>) first.

```
docker compose up -d --wait postgres &&
docker compose exec -T postgres pg_restore -U lynxprompt -d lynxprompt --single-transaction --exit-on-error --no-acl < lynxprompt.dump &&
docker compose run --rm instance migrate &&
docker compose up -d --wait
```

`pg_restore` restores everything or nothing. If the database is already in use, it stops and leaves it as it was. `migrate` then gives the server its login, which is not in the dump. It prints `"migrated": []` when the tables are right already.

**If the block stopped after `pg_restore`**, do not restore again. Continue with this block. You can repeat it:

```
docker compose up -d --wait postgres &&
docker compose exec -T postgres psql -U lynxprompt -tAc 'SELECT "readyAt" FROM "Instance"' &&
docker compose stop lynxprompt &&
docker compose run --rm instance migrate &&
docker compose up -d --wait
```

If it says that `"Instance"` does not exist, the dump is not in the database yet. Then run the first block again.

Try this once on another machine before you need it. The server starts only if the key belongs to the dump, so a successful start proves that the backup works.

### End all sign-ins

A restore also brings back the sign-ins, sign-in links, tokens and read links of the day of the backup. One that somebody ended or used later works again until its time runs out. If that matters, for example after a lost laptop, end all of them before the site opens:

1. Restore without the last line, `docker compose up -d --wait`, and without the `&&` before it. Both blocks above end with this line.
2. Run this block. It stops the server if it runs, and starts it only when all of them have ended:

```
docker compose stop lynxprompt &&
docker compose exec -T postgres psql -U lynxprompt --single-transaction -v ON_ERROR_STOP=1 <<'EOF' &&
DELETE FROM "Session";
DELETE FROM "CliSession";
DELETE FROM "VerificationToken";
UPDATE "ApiToken" SET "revokedAt" = now() WHERE "revokedAt" IS NULL;
EOF
docker compose up -d --wait
```

Then everyone has to sign in again, and to make new tokens and read links. Accounts and items stay. Each person can also do this for their own account under **Settings**: "Sign out everywhere" for the browsers, and "Revoke" for each token and read link.

## Change the key

Change it if someone may have seen it, and then also [the other secrets](<#the-other-secrets-in-env>). This seals everything again, and the server is stopped while it runs.

1. Make [a backup](<#back-up>). Then make no other backup until step 3 is done, because it would need both keys.
2. Stop the server, and put a new key into `.env` next to the old one:

   ```
   docker compose stop lynxprompt &&
   ! grep '^DATA_ENCRYPTION_KEY_PREVIOUS=.' .env &&
   NEW_KEY=$(openssl rand -hex 32) &&
   (umask 077; sed -e '/^DATA_ENCRYPTION_KEY_PREVIOUS=/d' -e 's/^DATA_ENCRYPTION_KEY=/DATA_ENCRYPTION_KEY_PREVIOUS=/' .env > .env.new &&
     echo "DATA_ENCRYPTION_KEY=$NEW_KEY" >> .env.new) &&
   mv .env.new .env
   ```

   Copy the new key to its safe place too. If the block prints a line with the old key, an earlier change is not finished. Continue with step 3.
3. Seal everything again, take the old key out, and start:

   ```
   docker compose run --rm instance rewrap &&
   (umask 077; grep -v '^DATA_ENCRYPTION_KEY_PREVIOUS=' .env > .env.new) &&
   mv .env.new .env &&
   docker compose up -d --wait
   ```

`rewrap` prints `"ready": true` and how many values of each kind it sealed again. If it stops, nothing is lost. Both keys are still in `.env`, so run step 3 again.

**Keep the old key as long as you keep backups from before the change.** Only the old key opens them. To restore a backup that was made during a change, put both keys into `.env`, and run `rewrap` after `migrate`.

### The other secrets in `.env`

Whoever saw your `.env` also saw the other secrets in it. Change them too:

- `NEXTAUTH_SECRET`: write a new value from `openssl rand -hex 32`. People stay signed in. Only the sign-in links that have not been used to sign in stop working.
- `DB_PASSWORD` and `DB_OWNER_PASSWORD`: [Troubleshooting](<https://geiserx.github.io/LynxPrompt/troubleshooting/index.md#the-database-does-not-take-the-login-in-database_owner_url>) has the commands.
- `SMTP_PASSWORD`, `GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_SECRET` and `TURNSTILE_SECRET_KEY`, if you use them: make a new one where you got the old one.

Then run `docker compose up -d --wait`.
