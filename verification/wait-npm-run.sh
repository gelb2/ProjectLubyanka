#!/usr/bin/env bash
set -euo pipefail
repo=$1 run=$2 expected=$3
failures=0
for ((poll=0; poll<720; poll++)); do
  if record=$(gh api "repos/$repo/actions/runs/$run" --jq '[.head_sha,.status,(.conclusion // "pending"),.run_attempt] | @tsv'); then
    failures=0
    IFS=$'\t' read -r sha status conclusion attempt <<< "$record"
    if [[ "$sha" != "$expected" ]]; then echo '게시 실행의 커밋이 후보와 다릅니다.' >&2; exit 1; fi
    if [[ "$status" == completed ]]; then
      echo "npm 게시 실행 $run · $conclusion"
      [[ "$conclusion" == success ]] && exit 0
      # A hosted job that no runner took is cancelled after a long wait, with no runner and no step. Nothing was
      # published, so the caller may dispatch again. A skipped, rejected or briefly queued job is a failure.
      # The jobs are those of the attempt just observed: a later rerun of the same run is not counted.
      [[ "$attempt" =~ ^[0-9]+$ ]] || exit 1
      unclaimed=$(gh api "repos/$repo/actions/runs/$run/attempts/$attempt/jobs?per_page=100" --jq '
        (if .total_count > (.jobs | length) then error("more jobs than one page") else . end)
        | (.jobs | length) as $all
        | ([.jobs[] | select(.conclusion == "cancelled" and ((.runner_name // "") == "") and ((.runner_id // 0) == 0) and (((.steps // []) | length) == 0)
            and (((.completed_at | fromdateiso8601) - (.created_at | fromdateiso8601)) >= 600))] | length) as $idle
        | ($all > 0 and $idle == $all)') || exit 1
      if [[ "$unclaimed" == true ]]; then echo "게시 실행 $run · 러너가 작업을 받지 못했습니다." >&2; exit 75; fi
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
