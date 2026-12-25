# Backup and restore

You need two things to get everything back. Keep them in two different places:

1. **A dump of the database.** It holds all accounts, items and versions. The contents in it are sealed.
2. **`DATA_ENCRYPTION_KEY`** from `.env`. It opens the contents. Without it a dump is useless. Whoever has both can read everything.

There is nothing else to save: LynxPrompt keeps no uploads, and the volume `tmp` holds only temporary files.

## Back up

The server can run meanwhile.

```sh
docker compose exec -T postgres pg_dump -U lynxprompt -Fc lynxprompt > lynxprompt.dump
```

Run it every day, and copy the file to another machine. When the command fails, the file is not a backup, so check its exit code in your script.

## Restore

This puts a dump into a new, empty installation. You need `compose.yml`, `.env` with **the same `DATA_ENCRYPTION_KEY`**, and `lynxprompt.dump` in one folder. The version in `compose.yml` is the one that made the dump, or a newer one.

```sh
docker compose up -d --wait postgres
docker compose exec -T postgres pg_restore -U lynxprompt -d lynxprompt --exit-on-error < lynxprompt.dump
docker compose run --rm instance migrate
docker compose up -d --wait
```

`pg_restore` stops when the database is not empty, so it cannot overwrite an installation that you still use.

Try this once on another machine, before you need it. The server starts only when the key fits the dump, so a start is a good test.

## Change the key

Change it when somebody may have seen it. Everything is sealed again, and the server can run meanwhile.

1. Make [a backup](#back-up).
2. In `.env`, move the old key to `DATA_ENCRYPTION_KEY_PREVIOUS`, and put a new one into `DATA_ENCRYPTION_KEY`. Copy the new key to its safe place too. These lines do it:

    ```sh
    OLD_KEY=$(sed -n 's/^DATA_ENCRYPTION_KEY=//p' .env)
    grep -v '^DATA_ENCRYPTION_KEY' .env > .env.new
    printf 'DATA_ENCRYPTION_KEY=%s\nDATA_ENCRYPTION_KEY_PREVIOUS=%s\n' "$(openssl rand -hex 32)" "$OLD_KEY" >> .env.new
    chmod 600 .env.new && mv .env.new .env
    ```

3. Start every server with both keys, and seal everything again:

    ```sh
    docker compose up -d --wait
    docker compose run --rm instance rewrap
    ```

4. When `rewrap` has printed `"ready": true`, remove `DATA_ENCRYPTION_KEY_PREVIOUS` from `.env`, and start again:

    ```sh
    grep -v '^DATA_ENCRYPTION_KEY_PREVIOUS=' .env > .env.new
    chmod 600 .env.new && mv .env.new .env
    docker compose up -d --wait
    ```

**Keep the old key as long as you keep backups from before the change.** They open only with it.

If `rewrap` stops, nothing is lost. Leave both keys in `.env` and run it again.
