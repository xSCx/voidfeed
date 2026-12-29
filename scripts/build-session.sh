#!/bin/sh
set -eu
if [ "$(uname -s)" != Darwin ]; then exit 0; fi
if ! xcode-select -p >/dev/null 2>&1; then
  echo 'X watch with onlyWhenActive requires the macOS Command Line Tools.' >&2
  exit 0
fi
swiftc -O scripts/session-state.swift -o dist/session-state
