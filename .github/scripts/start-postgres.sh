#!/usr/bin/env bash
# Starts a PostgreSQL for tests on 127.0.0.1:5432 of a GitHub runner, with the
# user and password `postgres`. Linux runs the version that the server ships
# with. A container cannot run on the other two, so macOS installs that version
# and Windows uses the one of the runner.
set -euo pipefail
if [ "$RUNNER_OS" = Linux ]; then
  docker run -d --name postgres -p 127.0.0.1:5432:5432 -e POSTGRES_PASSWORD=postgres postgres:18.6-alpine3.23 > /dev/null
  # The first start of the image listens on a socket only, and then starts again
  for _ in $(seq 60); do
    docker exec postgres pg_isready -h 127.0.0.1 -U postgres > /dev/null && exit 0
    sleep 1
  done
  echo "::error::PostgreSQL did not start"
  docker logs postgres
  exit 1
fi
if [ "$RUNNER_OS" = macOS ]; then
  HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew install --quiet postgresql@18
  bin="$(brew --prefix postgresql@18)/bin"
else
  bin=$(cygpath -u "$PGBIN")
fi
data="$RUNNER_TEMP/postgres"
"$bin/initdb" -D "$data" -U postgres -A trust --encoding=UTF8 --locale=C > /dev/null
# Without the redirects the step waits for the server to end
"$bin/pg_ctl" -D "$data" -l "$data.log" -w -o "-c listen_addresses=127.0.0.1 -c fsync=off" start < /dev/null > /dev/null 2>&1 || {
  echo "::error::PostgreSQL did not start"
  cat "$data.log"
  exit 1
}
"$bin/postgres" --version
