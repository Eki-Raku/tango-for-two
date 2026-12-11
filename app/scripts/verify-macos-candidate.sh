#!/usr/bin/env bash
set -euo pipefail

app="$1"
expected_id="$2"
artifacts="$3"
identifier=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app/Contents/Info.plist")
if [[ ! "$expected_id" =~ ^[a-zA-Z0-9.-]+$ || "$identifier" != "$expected_id" ]]; then
  printf 'Mac 候选包标识不符：预期 %s，实际 %s\n' "$expected_id" "$identifier" >&2
  exit 1
fi
codesign --verify --deep --strict --test-requirement "=identifier \"$expected_id\"" "$app"
codesign -dv --verbose=4 "$app" 2> "$artifacts/macos-signature.txt"
if [[ "${T2_MACOS_ADHOC:-0}" == 1 ]]; then
  grep -Fxq 'Signature=adhoc' "$artifacts/macos-signature.txt"
elif grep -Fxq 'Signature=adhoc' "$artifacts/macos-signature.txt"; then
  echo '发行候选需要有效的发行签名。本地试用请设置 T2_MACOS_ADHOC=1。' >&2
  exit 1
fi
codesign -d -r- "$app" 2>&1 | sed -n '/^designated => /p' > "$artifacts/macos-requirement.txt"
if [[ "${T2_MACOS_ADHOC:-0}" != 1 ]]; then
  test -s "$artifacts/macos-requirement.txt"
fi
