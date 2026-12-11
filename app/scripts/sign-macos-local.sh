#!/usr/bin/env bash
set -euo pipefail

app="$1"
identifier=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app/Contents/Info.plist")
if [[ ! "$identifier" =~ ^[a-zA-Z0-9.-]+$ ]]; then
  echo '应用包标识无效。' >&2
  exit 2
fi

/usr/bin/codesign --force --sign - --timestamp=none "$app"
/usr/bin/codesign --verify --deep --strict --test-requirement "=identifier \"$identifier\"" "$app"
