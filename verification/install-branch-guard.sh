#!/usr/bin/env bash
set -euo pipefail
root=$(git rev-parse --show-toplevel)
cd "$root"
target=$(git rev-parse --path-format=absolute --git-common-dir)/lubyanka-release-hooks
previous=$(git rev-parse --path-format=absolute --git-path hooks)
mkdir -p "$target"
if [[ "$previous" != "$target" ]]; then
  ln -sfn "$previous" "$target/previous"
fi
managed=(reference-transaction pre-commit post-commit post-merge)
for hook in "$target"/previous/*; do
  [[ -f "$hook" && -x "$hook" ]] || continue
  name=${hook##*/}
  [[ "$name" != *.sample && " ${managed[*]} " != *" $name "* ]] || continue
  ln -sfn "previous/$name" "$target/$name"
done
cp "$root/verification/branch-guard.sh" "$target/branch-guard"
cp "$root/verification/sync-local.sh" "$target/sync-local"
chmod +x "$target/branch-guard" "$target/sync-local"
for name in "${managed[@]}"; do rm -f "$target/$name"; done
cat > "$target/reference-transaction" <<'HOOK'
#!/usr/bin/env bash
set -euo pipefail
dir=$(dirname "$0")
input=$(mktemp)
trap 'rm -f "$input"' EXIT
cat > "$input"
"$dir/branch-guard" "$@" < "$input"
if [[ -x "$dir/previous/reference-transaction" ]]; then
  "$dir/previous/reference-transaction" "$@" < "$input"
fi
# A fetch that moved origin's shared branches may have completed local work.
if [[ "$1" == committed && -z "${LUBYANKA_SYNC_RUNNING:-}" ]] &&
   grep -Eq ' refs/remotes/origin/(main|develop)$' "$input"; then
  (sleep 1; "$dir/sync-local" --local) >> "$dir/sync-local.log" 2>&1 &
fi
HOOK
cat > "$target/pre-commit" <<'HOOK'
#!/usr/bin/env bash
set -euo pipefail
dir=$(dirname "$0")
if [[ -x "$dir/previous/pre-commit" ]]; then "$dir/previous/pre-commit" "$@"; fi
exec "$dir/sync-local" --check
HOOK
for name in post-commit post-merge; do
cat > "$target/$name" <<HOOK
#!/usr/bin/env bash
set -uo pipefail
dir=\$(dirname "\$0")
if [[ -x "\$dir/previous/$name" ]]; then "\$dir/previous/$name" "\$@" || exit \$?; fi
git remote get-url origin >/dev/null 2>&1 || exit 0
branch=\$(git symbolic-ref --quiet --short HEAD) || exit 0
case "\$branch" in main|develop) exit 0 ;; esac
# The next commit is refused until this push succeeds.
git push --quiet -u origin "\$branch" ||
  echo "origin에 \$branch 를 올리지 못했습니다. git push -u origin \$branch 를 다시 실행하세요." >&2
HOOK
done
chmod +x "$target"/{reference-transaction,pre-commit,post-commit,post-merge}
git config --local core.hooksPath "$target"
