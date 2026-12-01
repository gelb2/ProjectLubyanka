#!/usr/bin/env bash
# Exercise an installed tarball over real OpenSSH with two non-root identities.
set -euo pipefail
archive=$(realpath "$1")
image=${2:?Provide the image built from verification/authority/Dockerfile}
box=$(docker run -d --network none "$image" sleep 600)
trap 'docker rm -f "$box" >/dev/null' EXIT
docker cp "$archive" "$box:/tmp/package.tgz"
docker exec "$box" npm install -g --ignore-scripts --no-audit --no-fund --offline /tmp/package.tgz
docker exec "$box" sh -eu -c '
  ssh-keygen -A
  su -s /bin/sh observer -c "ssh-keygen -q -t ed25519 -N \"\" -f /home/observer/key"
  install -m 644 /home/observer/key.pub /etc/ssh/controller.pub
  chmod 700 /home/controller
  test ! -S /var/run/docker.sock
'
for file in main.py Sources/Feature.swift; do
  docker exec -u controller "$box" sh -eu -c '
    root=/home/controller/canonical
    mkdir -m 700 "$root"
    git init -q -b integration "$root"
    cd "$root"; mkdir -p "$(dirname "$1")"
    echo original > "$1"
    git add .
    git -c user.name=test -c user.email=test@example.invalid commit -qm baseline
  ' sh "$file"
  docker exec "$box" sh -eu -c '
    pkg=/usr/local/lib/node_modules/lubyanka-oracle-scaffold
    sed -e "s|@HOST_KEY@|/etc/ssh/ssh_host_ed25519_key|" -e "s|@PORT@|2233|" \
      -e "s|@KEYS_FILE@|/etc/ssh/controller.pub|" -e "s|@CONTROL_USER@|controller|" \
      -e "s|@AUTHORITY_BIN@|/usr/local/bin/lubyanka-authority|" -e "s|@CANONICAL_ROOT@|/home/controller/canonical|" \
      -e "s|@IMAGE_ID@|sha256:$(printf %064d 0)|" "$pkg/authority-sshd.conf.example" >/tmp/authority-sshd
    echo "ListenAddress 127.0.0.1" >>/tmp/authority-sshd
    echo "PidFile /run/authority-sshd.pid" >>/tmp/authority-sshd
  '
  docker exec "$box" /usr/sbin/sshd -f /tmp/authority-sshd
  client() {
    docker exec -u observer "$box" ssh -F /dev/null -T -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o IdentitiesOnly=yes -p 2233 -i /home/observer/key controller@127.0.0.1 "$@"
  }
  test "$(client status)" = '{"status":"unprepared","tasks":[]}'
  deny() { if "$@"; then echo 'Unexpected permission' >&2; exit 1; fi; }
  deny docker exec -u observer "$box" sh -c 'echo altered > /home/controller/canonical/"$1"' sh "$file"
  deny docker exec -u observer "$box" sh -c 'echo invalid > /home/controller/canonical/.git/refs/heads/integration'
  reject_request() {
    local expected=$1 message code=0
    shift
    message=$(client "$@" 2>&1) || code=$?
    test "$code" = 1 && [[ "$message" == *"$expected"* ]] || {
      echo "Wrong rejection for $*: exit $code, $message" >&2
      exit 1
    }
  }
  reject_request '예심 승인' run
  for request in sh approve worker judge 'git-receive-pack canonical' 'run other/path'; do
    reject_request 'run 또는 status' "$request"
  done
  test "$(client status)" = '{"status":"unprepared","tasks":[]}'
  docker exec -u controller "$box" sh -ec 'cd /home/controller/canonical; test "$(cat "$1")" = original; test -z "$(git status --porcelain)"; git fsck --no-dangling' sh "$file"
  docker exec "$box" sh -eu -c 'kill "$(cat /run/authority-sshd.pid)"; mv /home/controller/canonical /home/controller/test-"$(basename "$1")"' sh "$file"
  echo "PASS $file: observer and SSH denied writes; unapproved run refused; original content and refs intact."
done
