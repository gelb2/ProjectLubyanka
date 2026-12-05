#!/usr/bin/env bash
# Publishes the tested tarball as a release of this repository and installs it back from the public address.
# The job's own token creates the release: no maintainer signs in anywhere.
set -euo pipefail
archive=$1
# The reason for replacing earlier releases is one line. It is checked before anything is published.
[[ "${SUPERSEDE:-}" != *$'\n'* ]]
name=lubyanka-oracle-scaffold
pkg=./packages/lubyanka/package.json
test "$(node -p "require('$pkg').name")" = "$name"
version=$(node -p "require('$pkg').version")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
test "$GITHUB_REF" = refs/heads/main
test "$GITHUB_SHA" = "$(git rev-parse HEAD)"
test "$GITHUB_REPOSITORY" = gelb2/ProjectLubyanka
bash verification/check-main.sh
tag="v$version"
asset="$name-$version.tgz"
test "$(basename "$archive")" = "$asset"
address="https://github.com/$GITHUB_REPOSITORY/releases/download/$tag/$asset"
statuses="$RUNNER_TEMP/candidate-statuses.json"
gh api --paginate --slurp "repos/$GITHUB_REPOSITORY/commits/$GITHUB_SHA/statuses?per_page=100" > "$statuses"
expected=$(node verification/npm-candidate.mjs "$archive" "$statuses")
candidate_host=$(mktemp -d)
npm install --prefix "$candidate_host" --offline --ignore-scripts --no-audit --no-fund "$archive"
node verification/daemon-free.mjs "$candidate_host/node_modules/$name" --require-no-daemon
# The tag names the commit this job built from. A tag that already names another commit is never reused.
# Only "no such tag" counts as absent: a lookup that fails for another reason stops the job.
tagged() {
  local out kind sha
  if ! out=$(gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/$tag" 2>&1); then
    if grep -q 'HTTP 404' <<< "$out"; then return 0; fi
    echo "$out" >&2
    return 1
  fi
  kind=$(jq -r .object.type <<< "$out")
  sha=$(jq -r .object.sha <<< "$out")
  if [[ "$kind" == tag ]]; then sha=$(gh api "repos/$GITHUB_REPOSITORY/git/tags/$sha" --jq .object.sha); fi
  printf '%s\n' "$sha"
}
existing=$(tagged)
test -z "$existing" || test "$existing" = "$GITHUB_SHA"
# A job killed while it uploaded leaves a draft that nobody can download. It was never public: it is removed.
draft=$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" --jq ".[] | select(.tag_name == \"$tag\" and .draft) | .id" | head -n 1)
if [[ -n "$draft" ]]; then gh api --silent -X DELETE "repos/$GITHUB_REPOSITORY/releases/$draft"; fi
if ! gh release view "$tag" --repo "$GITHUB_REPOSITORY" > /dev/null 2>&1; then
  # A published release is never replaced. Running again checks what it serves.
  notes="lubyanka-oracle-scaffold ${version}

설치와 판 올림: packages/lubyanka/managed.md \"설치된 판을 새 판으로 올리기\"

\`\`\`
npm install --save-dev ${address}
\`\`\`

integrity: ${expected}"
  gh release create "$tag" "$archive" --repo "$GITHUB_REPOSITORY" --target "$GITHUB_SHA" --title "$name $version" --notes "$notes" --latest
fi
test "$(tagged)" = "$GITHUB_SHA"
# The public address is read without credentials, the way a host reads it.
downloaded="$RUNNER_TEMP/downloaded.tgz"
for attempt in {1..30}; do
  env -u GH_TOKEN -u GITHUB_TOKEN curl --fail --silent --show-error --location --output "$downloaded" "$address" && break
  sleep 5
done
served="sha512-$(openssl dgst -sha512 -binary "$downloaded" | openssl base64 -A)"
test "$served" = "$expected"
fresh=$(mktemp -d)
(cd "$fresh" && npm install --ignore-scripts --no-fund --no-audit "$address")
# What was installed is the tarball that was approved, not merely one the address served a moment ago.
installed=$(node verification/endpoint-install.mjs "$fresh")
test "$(jq -r .integrity <<< "$installed")" = "$expected"
(cd "$fresh" && node --input-type=module -e "import { evaluateOracle } from 'lubyanka-oracle-scaffold'; if (typeof evaluateOracle !== 'function') process.exit(1)")
node verification/daemon-free.mjs "$fresh/node_modules/$name" --require-no-daemon
# Earlier releases say that they have been replaced, when the maintainer gave a reason. Only lower versions
# are marked: running an older release again must not point a newer one backwards.
if [[ -n "${SUPERSEDE:-}" ]]; then
  notice="이 판은 사용 중단 대상입니다: ${SUPERSEDE} ${name} ${version}판으로 올리세요. ${address}"
  gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" --jq '.[].tag_name' | while read -r earlier; do
    [[ "$earlier" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || continue
    lower=$(node -e 'const [a,b]=process.argv.slice(1).map(v=>v.slice(1).split(".").map(Number));const d=a.map((n,i)=>n-b[i]).find(n=>n!==0)??0;console.log(d<0?"yes":"no")' "$earlier" "$tag")
    [[ "$lower" == yes ]] || continue
    body=$(gh release view "$earlier" --repo "$GITHUB_REPOSITORY" --json body --jq .body)
    if [[ "$body" == "이 판은 사용 중단 대상입니다:"* ]]; then body=$(printf '%s\n' "$body" | tail -n +3); fi
    gh release edit "$earlier" --repo "$GITHUB_REPOSITORY" --notes "${notice}

${body}" > /dev/null
  done
fi
echo "RELEASED $name@$version $expected $address"
