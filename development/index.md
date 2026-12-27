# Development

LynxPrompt is one Next.js app with one PostgreSQL database. The contract of the API, the files and the import is in [`spec/`](<https://github.com/GeiserX/LynxPrompt/tree/main/spec>). If the code and the contract differ, the code is wrong. [`src/server/README.md`](<https://github.com/GeiserX/LynxPrompt/blob/main/src/server/README.md>) describes the server.

## Start

You need Node.js 26 and Docker.

```
git clone https://github.com/GeiserX/LynxPrompt.git
cd LynxPrompt
npm install
npm run db:generate
export PGPASSWORD=$(openssl rand -hex 24)   # here the owner and the server share one password
export DB_PASSWORD=$PGPASSWORD
docker run -d --name lynxprompt-dev -p 127.0.0.1:5432:5432 -e POSTGRES_PASSWORD="$PGPASSWORD" postgres:18.6-alpine3.23
docker exec lynxprompt-dev sh -c 'until pg_isready -q -h 127.0.0.1; do sleep 1; done'
docker run -d --name lynxprompt-mail -p 127.0.0.1:1025:1025 -p 127.0.0.1:8025:8025 axllent/mailpit:v1.31.3

export DATABASE_OWNER_URL=postgresql://postgres@127.0.0.1:5432/postgres
export DATABASE_URL=postgresql://lynxprompt_server@127.0.0.1:5432/postgres   # `fresh` makes this login
export DATA_ENCRYPTION_KEY=$(openssl rand -hex 32)
export NEXTAUTH_SECRET=$(openssl rand -hex 32)
export NEXTAUTH_URL=http://localhost:3000 TRUSTED_PROXY=0
export SMTP_HOST=127.0.0.1 SMTP_PORT=1025 SMTP_REQUIRE_TLS=false   # the test mailbox has no TLS
npm run instance -- fresh
npm run dev
```

The sign-in links arrive at [http://localhost:8025](<http://localhost:8025>).

The server does not start without `DATABASE_URL` or `DATA_ENCRYPTION_KEY`. Run `fresh` only once for each new database. A new terminal needs the `export` lines again, with the same password and the same key.

To work with data of 4.x, import a copy of it into a new database: [Import from 4.x](<https://github.com/GeiserX/LynxPrompt/blob/main/src/server/README.md#import-from-4x>).

## Test

```
# The address of the owner with the password in it. Without this, the tests that need a database are skipped
export MIGRATE_TEST_DATABASE_URL=${DATABASE_OWNER_URL/@/:$PGPASSWORD@}
(cd cli && npm ci && npm run build)   # tests/client runs the built CLI
npx vitest run
npm run typecheck
```

Every test that needs a database creates its own on that server and removes it afterwards. CI also builds the image and runs `tests/image` and `tests/selfhost` with it. `tests/selfhost` runs the commands of the [install](<https://geiserx.github.io/LynxPrompt/getting-started/index.md>), [backup](<https://geiserx.github.io/LynxPrompt/backup/index.md>), [Kubernetes](<https://geiserx.github.io/LynxPrompt/kubernetes/index.md>) and upgrade pages as they are written. So change a page and its test together.

## Change a table

Change `prisma/schema.prisma` and `spec/database.json`, and write the migration from the difference:

```
git show origin/main:prisma/schema.prisma > /tmp/old.prisma
dir=prisma/migrations/$(date -u +%Y%m%d%H%M%S)_add_something
mkdir -p "$dir"
npx prisma migrate diff --from-schema /tmp/old.prisma --to-schema prisma/schema.prisma --script -o "$dir/migration.sql"
```

Add the name of the folder to `MIGRATIONS` in `src/server/schema.ts`. With a new foreign key, raise `FOREIGN_KEYS` there too. Then run `npm run instance -- migrate`.

Never change a migration that was released. The commands in the image apply the same files, in the order of their names.

The schemas and migrations of 4.x (`prisma/schema-*.prisma`, `prisma/migrations-*`) stay for the tests of the import. Nothing in the image uses them.

## Docs

Zensical builds the site in strict mode, and a script then checks it. CI runs the same commands:

```
pip install -r docs/requirements-docs.txt
python -m zensical build --clean --strict      # a broken link or anchor fails it
python -I .github/scripts/site-check.py site   # a page outside the nav, a missing image or a /rooted link fails it
python -m zensical serve
```

See [CONTRIBUTING.md](<https://github.com/GeiserX/LynxPrompt/blob/main/CONTRIBUTING.md>) for how to send a change.
