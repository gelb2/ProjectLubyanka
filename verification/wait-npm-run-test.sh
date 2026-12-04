#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")" && pwd)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export EVENTS="$fixture/events"
export PATH="$fixture:$PATH"
cat > "$fixture/gh" <<'FAKE'
#!/usr/bin/env bash
set -eu
if test "$1 $2" = 'api repos/owner/project/actions/runs/7/jobs'; then cat "$EVENTS.steps"; exit 0; fi
test "$1 $2" = 'api repos/owner/project/actions/runs/7'
event=$(head -1 "$EVENTS")
tail -n +2 "$EVENTS" > "$EVENTS.next"
mv "$EVENTS.next" "$EVENTS"
case "$event" in unavailable|'') exit 1 ;; esac
printf '%s\n' "$event" | tr ' ' '\t'
FAKE
printf '#!/bin/sh\nexit 0\n' > "$fixture/sleep"
chmod +x "$fixture/gh" "$fixture/sleep"
check() { bash "$root/wait-npm-run.sh" owner/project 7 expected; }
printf '%s\n' unavailable 'expected queued pending' 'expected completed success' > "$EVENTS"
check
echo 3 > "$EVENTS.steps"
for event in 'expected completed failure' 'other completed success' unavailable; do
  printf '%s\n' "$event" > "$EVENTS"
  if check; then echo "예상 밖의 성공 · $event" >&2; exit 1; fi
done
# A run that ended after running steps is a failure. A run whose job no runner took may be dispatched again.
printf '%s\n' 'expected completed failure' > "$EVENTS"
status=0; check || status=$?
test "$status" = 1
echo 0 > "$EVENTS.steps"
printf '%s\n' 'expected completed failure' > "$EVENTS"
status=0; check 2>/dev/null || status=$?
test "$status" = 75
