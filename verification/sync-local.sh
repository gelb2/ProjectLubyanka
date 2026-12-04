#!/usr/bin/env bash
# Keep this clone identical to origin: mirror main/develop, refuse unpushed work,
# and remove worktrees and branches whose pull request was merged.
#   sync-local.sh           fetch, fast-forward main/develop, clean completed worktrees
#   sync-local.sh --check   fetch and fail when local and origin commits differ
#   sync-local.sh --local   same as the default, without fetching
set -euo pipefail
mode=${1:-}
case "$mode" in ''|--check|--local) ;; *) echo 'usage: sync-local.sh [--check|--local]' >&2; exit 2 ;; esac
# A fetch made by the check still lets the reference hook start the cleanup.
[[ "$mode" == --check ]] || export LUBYANKA_SYNC_RUNNING=1
# Hooks pass the caller's index and directory variables. This script inspects other worktrees.
for name in $(env | sed -n 's/^\(GIT_[A-Z_]*\)=.*/\1/p'); do
  case "$name" in GIT_CONFIG_*|GIT_SSH*|GIT_ASKPASS|GIT_TERMINAL_PROMPT) ;; *) unset "$name" ;; esac
done
common=$(git rev-parse --path-format=absolute --git-common-dir)
remote=origin
git remote get-url "$remote" >/dev/null 2>&1 || exit 0
if [[ "$mode" != --local ]]; then
  git fetch --quiet --prune "$remote" || { echo "원격 $remote 를 조회할 수 없습니다. 연결을 확인한 뒤 다시 실행하세요." >&2; exit 1; }
fi
shared="main develop"

if [[ "$mode" == --check ]]; then
  status=0
  for name in $shared; do
    local_tip=$(git rev-parse --verify --quiet "refs/heads/$name") || continue
    remote_tip=$(git rev-parse --verify --quiet "refs/remotes/$remote/$name") || continue
    if [[ "$local_tip" != "$remote_tip" ]]; then
      echo "로컬 $name($local_tip)과 $remote/$name($remote_tip)이 다릅니다. bash verification/sync-local.sh 를 실행하세요." >&2
      status=1
    fi
  done
  branch=$(git symbolic-ref --quiet --short HEAD) || { echo '분리된 HEAD에서는 커밋할 수 없습니다. develop에서 만든 브랜치를 사용하세요.' >&2; exit 1; }
  if upstream=$(git rev-parse --verify --quiet "refs/remotes/$remote/$branch"); then
    if [[ "$(git rev-parse HEAD)" != "$upstream" ]]; then
      echo "$branch 와 $remote/$branch 의 커밋이 다릅니다. git push 또는 git pull --ff-only 로 맞춘 뒤 커밋하세요." >&2
      status=1
    fi
  elif [[ -n "$(git rev-list -n 1 HEAD --not --remotes="$remote")" ]]; then
    echo "$branch 에 원격에 없는 커밋이 있습니다. git push -u $remote $branch 를 먼저 실행하세요." >&2
    status=1
  fi
  exit $status
fi

# The lock is a directory: creation is atomic and a crashed owner is detected by PID.
lock="$common/lubyanka-sync.lock"
if ! mkdir "$lock" 2>/dev/null; then
  owner=$(cat "$lock/pid" 2>/dev/null || true)
  if [[ "$owner" =~ ^[0-9]+$ ]] && kill -0 "$owner" 2>/dev/null; then exit 0; fi
  rm -rf "$lock"; mkdir "$lock"
fi
echo $$ > "$lock/pid"
trap 'rm -rf "$lock"' EXIT

worktree_of() { # prints the worktree path that has this branch checked out
  git worktree list --porcelain | awk -v ref="refs/heads/$1" '/^worktree /{w=substr($0,10)} $0=="branch " ref {print w}'
}
for name in $shared; do
  remote_tip=$(git rev-parse --verify --quiet "refs/remotes/$remote/$name") || continue
  local_tip=$(git rev-parse --verify --quiet "refs/heads/$name") || continue
  [[ "$local_tip" != "$remote_tip" ]] || continue
  if ! git merge-base --is-ancestor "$local_tip" "$remote_tip"; then
    echo "로컬 $name 에 $remote/$name 에 없는 커밋이 있습니다. 내용을 확인하세요 · $local_tip" >&2; continue
  fi
  tree=$(worktree_of "$name")
  if [[ -z "$tree" ]]; then git update-ref "refs/heads/$name" "$remote_tip" "$local_tip"
  else git -C "$tree" merge --quiet --ff-only "$remote_tip" ||
    echo "$tree 의 변경과 겹쳐 $name 을 갱신하지 못했습니다." >&2
  fi
done

integration=$(git rev-parse --verify --quiet "refs/remotes/$remote/develop") || exit 0
mainline=$( { git rev-list --first-parent "$integration"; git rev-list --first-parent "refs/remotes/$remote/main" 2>/dev/null || true; } | sort -u)
completed() { # a merged tip is reachable from develop but was never a develop or main commit itself
  local tip=$1
  if git merge-base --is-ancestor "$tip" "$integration"; then
    ! grep -qx "$tip" <<< "$mainline"
  else
    # Rebased or cherry-picked work: every patch already exists on develop.
    [[ -n "$(git cherry "$integration" "$tip")" ]] && ! git cherry "$integration" "$tip" | grep -q '^+'
  fi
}
here=$(git rev-parse --show-toplevel 2>/dev/null || true)
primary=$(git worktree list --porcelain | awk 'NR==1{print substr($0,10)}')
git worktree list --porcelain | awk '/^worktree /{w=substr($0,10)} /^branch /{b=substr($0,8)} /^locked/{l=1} /^$/{if(b!="")print l+0 "\t" b "\t" w; b="";l=0} END{if(b!="")print l+0 "\t" b "\t" w}' |
while IFS=$'\t' read -r locked ref path; do
  name=${ref#refs/heads/}
  [[ "$locked" == 0 && "$path" != "$primary" && "$path" != "$here" && " $shared " != *" $name "* ]] || continue
  [[ -d "$path" ]] || continue
  completed "$(git rev-parse "$ref")" || continue
  [[ -z "$(git -C "$path" status --porcelain)" ]] || { echo "완료된 $name 의 워크트리에 변경이 남아 있어 보존했습니다 · $path" >&2; continue; }
  git worktree remove "$path" && echo "완료된 워크트리 삭제 · $path ($name)"
done
git worktree prune
current=$(git symbolic-ref --quiet --short HEAD || true)
git for-each-ref --format='%(refname:short)' refs/heads | while read -r name; do
  [[ " $shared " != *" $name "* && "$name" != "$current" && -z "$(worktree_of "$name")" ]] || continue
  completed "$(git rev-parse "refs/heads/$name")" || continue
  git branch -q -D "$name" && echo "완료된 브랜치 삭제 · $name"
done
