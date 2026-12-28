#!/bin/sh
# Attacks the running system and checks that every attack fails.
set -u
cd "$(dirname "$0")"
url=${1:-http://localhost:8110}
bad=0
check() { # what, expected, got
  if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1: expected '$2', got '$3'"; bad=1; fi
}
code() { curl -s -o /dev/null -m 10 -w '%{http_code}' "$@"; }
header() { curl -sI "$1" | tr -d '\r' | grep -ic "^$2:"; }
inside() { service=$1; shift; docker compose exec -T "$service" "$@" >/dev/null 2>&1 && echo yes || echo no; }

asset=$(curl -s "$url/" | grep -oE '[^"]+\.js' | grep -v theme | head -1)
for path in / "/${asset#/}"; do
  for name in Content-Security-Policy X-Content-Type-Options Permissions-Policy; do check "$name on $path" 1 "$(header "$url$path" $name)"; done
done
check "a body of 1 MB" 413 "$(head -c 1000000 /dev/zero | code -X POST --data-binary @- "$url/api/matches")"
for s in server site; do
  check "$s does not run as root" no "$(inside $s sh -c '[ "$(id -u)" = 0 ]')"
  check "$s cannot change its files" no "$(inside $s sh -c 'touch /usr/local/bin/x || touch /etc/x')"
done
check "server cannot reach the internet" no "$(inside server wget -q -T 3 -O /dev/null https://example.com)"
check "a replay outside of its folder" 0 "$(curl -s --path-as-is "$url/api/matches/..%2f..%2fetc%2fpasswd" | grep -c root:)"
check "a replay with a strange name" 404 "$(code "$url/api/matches/..passwd")"
exit $bad
