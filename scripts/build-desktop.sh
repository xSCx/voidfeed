#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p dist
tmp=$(mktemp -d "$PWD/dist/.desktop.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
bundle="$tmp/Voidfeed.app"
mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources" "$tmp/Voidfeed.iconset"
cp scripts/desktop/Info.plist "$bundle/Contents/"
swift scripts/desktop/icon.swift "$tmp/Voidfeed.iconset"
iconutil -c icns "$tmp/Voidfeed.iconset" -o "$bundle/Contents/Resources/Voidfeed.icns"
swiftc -O -target "$(uname -m)-apple-macos13.0" scripts/desktop/main.swift scripts/desktop/DesktopPanel.swift -o "$bundle/Contents/MacOS/Voidfeed"
codesign --force --sign - "$bundle"
codesign --verify --strict "$bundle"
ditto "$bundle" dist/Voidfeed.app
echo "Built $PWD/dist/Voidfeed.app"
