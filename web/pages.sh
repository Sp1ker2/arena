#!/bin/sh
# Builds the version that works without a server into web/dist-pages: the same
# pages, and the game server as WebAssembly next to them.
set -eu
cd "$(dirname "$0")"
go=${GO:-go}
files=$(mktemp -d)
trap 'rm -rf "$files"' EXIT
(
  cd ../server
  GOOS=js GOARCH=wasm $go build -trimpath -ldflags="-s -w" -o "$files/arena.wasm" ./cmd/browser
  cp "$($go env GOROOT)/lib/wasm/wasm_exec.js" "$files/"
)
gzip -9n "$files/arena.wasm"
# A new server lives in a new folder, so old and new files never meet.
engine=engine-$(cat "$files"/* | shasum -a 256 | cut -c1-12)
VITE_DEMO=1 VITE_ENGINE=$engine npm run build
mkdir "dist-pages/$engine"
cp -R "$files"/. "dist-pages/$engine/"
cp dist-pages/index.html dist-pages/404.html # any address opens the site
du -sh dist-pages
