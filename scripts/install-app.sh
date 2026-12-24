#!/bin/bash
# Builds the app from this folder and puts it in /Applications.
set -euo pipefail
cd "$(dirname "$0")/.."

name="Ezadev Orchestrator"
target="/Applications/$name.app"
# Not dist/mac-arm64: a copy of the app can be open from there.
work="dist/install"
binary="Contents/MacOS/$name"

pids() { pgrep -f "^$1/$binary" || true; }

pnpm typecheck
pnpm test
rm -rf "$work"
pnpm build
pnpm exec electron-builder --mac --dir -c.directories.output="$work"
new=$(echo "$work"/mac*/"$name.app")
codesign --verify --deep --strict "$new"

running=$(pids "$target")
if [ -n "$running" ]; then
  answer=n
  [ -t 0 ] && read -r -p "$name is open. Quit it now? Agents that are working will stop. [y/N] " answer
  if [[ ! "$answer" =~ ^[Yy]$ ]]; then
    echo "Not installed. Quit $name, then run this command again."
    exit 1
  fi
  kill $running 2>/dev/null || true
  for _ in {1..40}; do [ -z "$(pids "$target")" ] && break; sleep 0.25; done
  if [ -n "$(pids "$target")" ]; then
    echo "Not installed. $name did not quit."
    exit 1
  fi
fi

[ -e "$target" ] && mv "$target" "$work/previous.app"
if ! mv "$new" "$target"; then
  [ -e "$work/previous.app" ] && mv "$work/previous.app" "$target"
  echo "Not installed. The version you had is still in place."
  exit 1
fi
rm -rf "$work"
# An old copy left in dist is easy to open by mistake.
[ -n "$(pids "$PWD/dist/.*")" ] || rm -rf dist
echo "Installed: $target ($(git log -1 --format='%h %s')$([ -n "$(git status --porcelain)" ] && echo ', plus uncommitted changes'))"

if [ -n "$(pids ".*")" ]; then
  echo "Another copy of $name is open. Quit it, then open the one in Applications."
else
  open "$target"
fi
