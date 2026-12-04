#!/usr/bin/env bash
set -euo pipefail
archive=${1:?installed candidate tarball}
probe=$(cd "$(dirname "$0")" && pwd -P)/session-native.mjs
temp=$(cd "$(mktemp -d)" && pwd -P)
trap 'node -e "require(\"node:fs\").rmSync(process.argv[1], {recursive:true,force:true})" "$temp"' EXIT
mkdir -p "$temp/install" "$temp/home"
npm install --offline --ignore-scripts --no-audit --no-fund --cache "$temp/cache" --prefix "$temp/install" "$archive"
bin="$temp/install/node_modules/.bin/lubyanka"
for mode in raw controlled; do
  mkdir -p "$temp/$mode/workspace" "$temp/$mode/profile"
  (cd "$temp/$mode/workspace"
   env -i HOME="$temp/home" PATH="$PATH" CODEX_HOME="$temp/$mode/profile" \
     GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 node "$probe" "$mode" "$bin")
done
