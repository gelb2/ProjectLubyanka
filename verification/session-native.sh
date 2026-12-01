#!/usr/bin/env bash
set -euo pipefail
archive=${1:?installed candidate tarball}
os=${2:?local test OS image}
models=${3:?local model client image}
temp=$(mktemp -d)
tag=lubyanka-native-probe-$$
cleanup() {
  docker image rm "$tag:client" "$tag:os" "$tag:models" >/dev/null 2>&1 || :
  rm -rf "$temp"
}
trap cleanup EXIT
cp "$archive" "$temp/package.tgz"
cp "$(dirname "$0")/session-native.mjs" "$temp/probe.mjs"
docker tag "$os" "$tag:os"
docker tag "$models" "$tag:models"
# Test-owned policy applies only inside this disposable container.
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
POLICY
docker build -q -t "$tag:client" --build-arg "BASE=$tag:os" --build-arg "MODELS=$tag:models" -f - "$temp" <<'BUILD'
ARG BASE
ARG MODELS
FROM ${MODELS} AS providers
FROM ${BASE}
COPY --from=providers /usr/local/lib/node_modules/@openai/codex /usr/local/lib/node_modules/@openai/codex
RUN ln -s ../lib/node_modules/@openai/codex/bin/codex.js /usr/local/bin/codex
COPY package.tgz /tmp/package.tgz
RUN npm install -g --offline --ignore-scripts --no-audit --no-fund /tmp/package.tgz
WORKDIR /home/observer/fixture
RUN chown observer:observer .
COPY requirements.toml /etc/codex/requirements.toml
COPY probe.mjs /tmp/probe.mjs
USER observer
ENV HOME=/home/observer
CMD ["node","/tmp/probe.mjs"]
BUILD
docker run --rm --network=none "$tag:client"
