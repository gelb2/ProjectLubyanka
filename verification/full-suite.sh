#!/usr/bin/env bash
# The installed suites and the real-model suites. They are not part of a pull request check or the publish gate.
#   bash verification/full-suite.sh              pack this checkout's package and run everything
#   bash verification/full-suite.sh --installed  only the suites that need no model
set -euo pipefail
case "${1:-}" in ''|--installed) ;; *) echo 'usage: bash verification/full-suite.sh [--installed]' >&2; exit 2 ;; esac
root=$(git rev-parse --show-toplevel)
cd "$root"
node verification/standalone.mjs
node verification/release.mjs
[[ ${1:-} != --installed ]] || exit 0
candidate=$(cd "$(mktemp -d)" && pwd -P)
trap 'rm -rf "$candidate"' EXIT
pkg=packages/lubyanka
name=$(node -p "require('./$pkg/package.json').name")
version=$(node -p "require('./$pkg/package.json').version")
(tarball_dir="$candidate"; cd "$pkg"; npm pack --offline --ignore-scripts --pack-destination "$tarball_dir" --silent)
archive="$candidate/$name-$version.tgz"
mkdir "$candidate/live"
(cd "$candidate/live"; npm install --offline --ignore-scripts --no-fund --no-audit "$archive")
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native registered
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native upgrade state "$archive"
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native live
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native live-scout
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native cancel
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native openings
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native worktree
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native device-compat
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native unchanged-questions
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native unchanged-rescouted
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric native
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native visual native
mkdir "$candidate/previous"
# An earlier version for the upgrade checks, from the archive of what was published on the registry.
npm install --prefix "$candidate/previous" --ignore-scripts --no-audit --no-fund https://github.com/gelb2/ProjectLubyanka/releases/download/npm-archive/lubyanka-oracle-scaffold-0.12.2.tgz
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric disconnect
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric disconnect-unbound
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric orphan-recover
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric wrong-reference
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric missing-stop
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native visual wrong-reference
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native visual transient-capture
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native visual wrong-capture
node verification/fallback-trial.mjs "$candidate/live/node_modules/.bin/lubyanka" native v1 "$candidate/previous/node_modules/.bin/lubyanka"
node verification/partial-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native approval
for overlap in disconnect-claims duplicate-stop cancel-race cancel-audit missing-evidence invalid-evidence later-candidate-fault; do
  node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric "$overlap"
done
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric baseline "$candidate/previous/node_modules/.bin/lubyanka"
# release.mjs already checks the v2 correction and purge budgets on this archive.
for fault in orphan timeout; do
  node verification/fallback-trial.mjs "$candidate/live/node_modules/.bin/lubyanka" native "$fault"
done
# These checks assert one judgment of a real model. The same build returned the other verdict in
# two of six runs on 2026-12-04, so a miss is retried and every attempt is printed.
judged() {
  local attempt
  for attempt in 1 2 3; do
    if "$@"; then echo "JUDGED attempt $attempt passed · ${*:2}"; return 0; fi
    echo "JUDGED attempt $attempt failed · ${*:2}" >&2
  done
  return 1
}
for sample in staleDoc wrongCode alignedDoc; do
  judged node verification/model-trial.mjs "$sample" "$candidate/live/node_modules/.bin/lubyanka"
done
judged node verification/razbor-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native live
for sample in UNDER_SCOPED AUDITOR_OVERREACH GATE_GAP SESSION_BOUNDARY; do
  judged node verification/razbor-semantic.mjs "$candidate/live/node_modules/.bin/lubyanka" "$sample"
done
node verification/live-caption.mjs "$candidate/live/node_modules/.bin/lubyanka" native
bash verification/session-native.sh "$archive"
