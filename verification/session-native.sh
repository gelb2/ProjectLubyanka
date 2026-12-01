#!/usr/bin/env bash
set -euo pipefail
archive=${1:?installed candidate tarball}
os=${2:?local test OS image}
models=${3:?local model client image}
if [[ $# == 3 ]]; then
  bash "$0" "$@" raw
  bash "$0" "$@" controlled
  exit
fi
mode=$4
temp=$(mktemp -d)
provider=
client=
cleanup() {
  if [[ -n $client ]]; then docker rm -f "$client" >/dev/null; fi
  if [[ -n $provider ]]; then docker rm "$provider" >/dev/null; fi
  rm -rf "$temp"
}
trap cleanup EXIT
# Copy the installed client between disposable containers. The caller owns both images.
provider=$(docker create --network=none "$models" /bin/true)
client=$(docker run -d --network=none --entrypoint sleep "$os" infinity)
docker cp "$provider:/usr/local/lib/node_modules/@openai/codex" - | docker cp - "$client:/tmp"
docker cp "$archive" "$client:/tmp/package.tgz"
docker cp "$(dirname "$0")/session-native.mjs" "$client:/tmp/probe.mjs"
docker exec "$client" sh -ec '
  ln -s /tmp/codex/bin/codex.js /usr/local/bin/codex
  npm install -g --offline --ignore-scripts --no-audit --no-fund /tmp/package.tgz
  mkdir -p /etc/codex /home/observer/fixture
  chown observer:observer /home/observer/fixture
'
# Test-owned policy applies only inside this container.
cat > "$temp/requirements.toml" <<'POLICY'
allow_managed_hooks_only = true
[features]
hooks = true
[[hooks.UserPromptSubmit]]
[[hooks.UserPromptSubmit.hooks]]
type = "command"
command = "/usr/local/bin/node /usr/local/lib/node_modules/lubyanka-oracle-scaffold/session.mjs hook /home/observer/fixture/project /home/observer/fixture || exit 2"
[[hooks.PreToolUse]]
[[hooks.PreToolUse.hooks]]
type = "command"
command = "/usr/local/bin/node /usr/local/lib/node_modules/lubyanka-oracle-scaffold/session.mjs hook /home/observer/fixture/project /home/observer/fixture || exit 2"
[[hooks.Stop]]
[[hooks.Stop.hooks]]
type = "command"
command = "/usr/local/bin/node /usr/local/lib/node_modules/lubyanka-oracle-scaffold/session.mjs hook /home/observer/fixture/project /home/observer/fixture || exit 2"
POLICY
docker cp "$temp/requirements.toml" "$client:/etc/codex/requirements.toml"
docker exec -u observer -w /home/observer/fixture -e HOME=/home/observer "$client" node /tmp/probe.mjs "$mode"
