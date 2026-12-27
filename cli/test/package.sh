#!/usr/bin/env bash
# Packs the npm package, installs it into an empty folder and uses it as a
# person and as another program would. Prints the path of the packed file.
#   package.sh <folder for the packed file>
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p "$1"
out=$(cd "$1" && pwd)
version=$(node -p 'require("./package.json").version')
fail() { echo "::error::$*" >&2; exit 1; }

npm pack --silent --pack-destination "$out" > /dev/null
packed="$out/lynxprompt-$version.tgz"
files=$(tar -tzf "$packed" | sort | tr '\n' ' ')
[ "$files" = "package/LICENSE package/README.md package/dist/client.d.ts package/dist/client.js package/dist/index.js package/dist/yaml.LICENSE package/package.json " ] || fail "the package holds other files than expected: $files"

project=$(mktemp -d)
trap 'rm -rf "$project"' EXIT
cd "$project"
echo '{ "private": true, "type": "module" }' > package.json
npm install --silent --no-audit --no-fund "$packed"

# Nothing else is installed with it
[ "$(ls node_modules)" = lynxprompt ] || fail "it installs more than itself: $(ls node_modules | tr '\n' ' ')"
size=$(du -sk node_modules/lynxprompt | cut -f1)
[ "$size" -lt 800 ] || fail "it takes $size kB, more than the 800 kB it may"

for name in lynxp lynxprompt; do
  [ "$(npx --no-install "$name" --version)" = "$version" ] || fail "$name --version does not print $version"
done

# As the editor extension and the GitHub Action use it: both ways to load a module, and with types
cat > use.ts <<'TS'
import { check, Problem, push, Settings, type Ui } from "lynxprompt/client";
const ui: Ui = { ask: async () => null, tell: () => {} };
const places = check({ cwd: ".", user: false, what: [] });
const failed: string | null = await push({ ui, settings: new Settings(), userAgent: "test/1" }, { cwd: ".", user: false, what: [] }).then(() => null, (e: unknown) => (e instanceof Problem ? e.code : "other"));
console.log(places.length, failed);
TS
for resolution in "NodeNext NodeNext" "ESNext Bundler"; do
  set -- $resolution
  "$OLDPWD/node_modules/.bin/tsc" --strict --target ES2024 --module "$1" --moduleResolution "$2" --types node --typeRoots "$OLDPWD/node_modules/@types" --outDir "out-$1" use.ts || fail "the types do not fit $1"
done
got=$(LYNXPROMPT_CONFIG_DIR="$project/config" node out-NodeNext/use.js)
[ "$got" = "0 sign_in_required" ] || fail "the client answered: $got"
node --input-type=commonjs -e 'if (typeof require("lynxprompt/client").pull !== "function") process.exit(1)' || fail "require does not load the client"

echo "$packed"
