# Backup and restore

You need two things to get everything back. Keep them in two different places:

1. **A dump of the database.** It holds all accounts, items and versions. The contents in it are sealed.
2. **`DATA_ENCRYPTION_KEY`** from `.env`. It opens the contents. Without it a dump is useless. Whoever has both can read everything.

There is nothing else to save: LynxPrompt keeps no uploads, and the volume `tmp` holds only temporary files.

## Back up

The server can run meanwhile.

```sh
(umask 077; docker compose exec -T postgres pg_dump -U lynxprompt -Fc lynxprompt > lynxprompt.dump)
```

Run it every day, and copy the file to another machine. When the command fails, the file is not a backup, so check its exit code in your script.

## Restore

This puts a dump into a new, empty installation. You need `compose.yml`, `.env` with **the same `DATA_ENCRYPTION_KEY`**, and `lynxprompt.dump` in one folder. The version in `compose.yml` is the one that made the dump, or a newer one.

```sh
docker compose up -d --wait postgres &&
docker compose exec -T postgres pg_restore -U lynxprompt -d lynxprompt --single-transaction --exit-on-error --no-acl < lynxprompt.dump &&
docker compose run --rm instance migrate &&
docker compose up -d --wait
```

`pg_restore` brings everything or nothing. It stops at an installation that you still use, and leaves it as it was. `migrate` then gives the server its login, which is not in the dump.

**When the block stopped after `pg_restore`**, do not restore again. Go on with this one, as often as you need:

```sh
docker compose up -d --wait postgres &&
docker compose exec -T postgres psql -U lynxprompt -tAc 'SELECT "readyAt" FROM "Instance"' &&
docker compose run --rm instance migrate &&
docker compose up -d --wait
```

When it says that `"Instance"` does not exist, the dump is not in the database yet. Then run the first block again.

Try this once on another machine, before you need it. The server starts only when the key fits the dump, so a start is a good test.

## Change the key

Change it when somebody may have seen it. Everything is sealed again, and the server is stopped meanwhile.

1. Make [a backup](#back-up). Then make no other one until step 3 is done: it would need both keys.
2. Stop the server, and put a new key into `.env` next to the old one:

    ```sh
    docker compose stop lynxprompt &&
    ! grep '^DATA_ENCRYPTION_KEY_PREVIOUS=.' .env &&
    NEW_KEY=$(openssl rand -hex 32) &&
    (umask 077; sed -e '/^DATA_ENCRYPTION_KEY_PREVIOUS=/d' -e 's/^DATA_ENCRYPTION_KEY=/DATA_ENCRYPTION_KEY_PREVIOUS=/' .env > .env.new &&
      echo "DATA_ENCRYPTION_KEY=$NEW_KEY" >> .env.new) &&
    mv .env.new .env
    ```

    Copy the new key to its safe place too. If the block prints a line, another change is not done yet. Go on with step 3.

3. Seal everything again, take the old key out, and start:

    ```sh
    docker compose run --rm instance rewrap &&
    (umask 077; grep -v '^DATA_ENCRYPTION_KEY_PREVIOUS=' .env > .env.new) &&
    mv .env.new .env &&
    docker compose up -d --wait
    ```

If `rewrap` stops, nothing is lost. Both keys are still in `.env`, so run step 3 again.

**Keep the old key as long as you keep backups from before the change.** They open only with it. To restore a backup from the middle of a change, write both keys into `.env`, and run `rewrap` after `migrate`.
