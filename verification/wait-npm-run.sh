#!/usr/bin/env bash
set -euo pipefail
repo=$1 run=$2 expected=$3
failures=0
for ((poll=0; poll<720; poll++)); do
  if record=$(gh api "repos/$repo/actions/runs/$run" --jq '[.head_sha,.status,(.conclusion // "pending")] | @tsv'); then
    failures=0
    IFS=$'\t' read -r sha status conclusion <<< "$record"
    if [[ "$sha" != "$expected" ]]; then echo '게시 실행의 커밋이 후보와 다릅니다.' >&2; exit 1; fi
    if [[ "$status" == completed ]]; then
      echo "npm 게시 실행 $run · $conclusion"
      [[ "$conclusion" == success ]] && exit 0
      # A hosted job that no runner took ends without running a step. Nothing was published, so the caller may dispatch again.
      steps=$(gh api "repos/$repo/actions/runs/$run/jobs" --jq '[.jobs[].steps[]?] | length') || exit 1
      if [[ "$steps" == 0 ]]; then echo "게시 실행 $run · 러너가 작업을 받지 못했습니다." >&2; exit 75; fi
      exit 1
    fi
  else
    failures=$((failures+1))
    if ((failures >= 12)); then echo "게시 실행 $run 조회 실패" >&2; exit 1; fi
  fi
  sleep 5
done
echo "게시 실행 $run 대기 시간 초과" >&2
exit 1
