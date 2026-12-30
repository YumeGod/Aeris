#!/usr/bin/env bash
# Exercise the files users download without resolving dependencies from the checkout.
set -euo pipefail
version=$(node scripts/release-version.mjs)
work=$(mktemp -d)
stop_server() {
  if [[ -n ${pid:-} ]]; then
    kill "$pid" 2>/dev/null || :
    wait "$pid" || :
    pid=
  fi
}
trap 'stop_server; rm -r -- "$work"' EXIT
(cd release && shasum -a 256 --check SHA256SUMS)
tar -xzf "release/aeris-$version.tar.gz" -C "$work"
cd "$work/aeris-$version"
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
check_server() {
  local entry=$1 url path
  shift
  env -i PATH="$PATH" HOME="$work" PORT=0 node "$entry" >"$work/server.log" &
  pid=$!
  for _ in {1..100}; do
    kill -0 "$pid"
    url=$(grep -Eo 'http://127\.0\.0\.1:[0-9]+/' "$work/server.log" || :)
    if [[ -n "$url" ]]; then
      for path in "$@"; do
        curl --fail --silent --show-error --max-time 5 --noproxy '*' "$url$path" -o /dev/null
      done
      stop_server
      return 0
    fi
    sleep 0.1
  done
  echo "$entry startup timed out." >&2
  return 1
}

check_server server/setup.mjs setup
check_server server/start.mjs '' readyz admin mail-body.html pdfjs/legacy/build/pdf.worker.min.mjs
echo "Aeris $version package is ready."
