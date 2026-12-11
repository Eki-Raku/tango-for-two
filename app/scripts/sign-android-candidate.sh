#!/usr/bin/env bash
set -euo pipefail

repo="$1"
apksigner="$2"
apk="$3"
artifact="$4"

config="${T2_ANDROID_SIGNING_CONFIG:-$HOME/Library/Application Support/T2 Release Signing/t2-android-signing.conf}"
if [[ -n "${T2_ANDROID_SIGNING_CONFIG:-}" || ( -z "${T2_ANDROID_KEYSTORE:-}" && -f "$config" ) ]]; then
  if [[ "$config" != /* || ! -f "$config" || -L "$config" || ! -O "$config" ]]; then
    echo 'Android 本机签名配置须为当前用户的普通文件' >&2
    exit 1
  fi
  config="$(realpath "$config")"
  if [[ "$config" == "$repo/"* ]]; then
    echo 'Android 本机签名配置须位于仓库外' >&2
    exit 1
  fi
  if [[ "$(uname -s)" == Darwin ]]; then
    mode="$(stat -f %Lp "$config")"
  else
    mode="$(stat -c %a "$config")"
  fi
  if [[ "$mode" != 600 ]]; then
    echo 'Android 本机签名配置须使用 0600 权限' >&2
    exit 1
  fi
  # shellcheck disable=SC1090
  source "$config"
fi

external_file() {
  local path
  if [[ "$1" != /* || ! -f "$1" || ! -r "$1" ]]; then
    echo "$2 必须是仓库外可读文件的绝对路径" >&2
    return 1
  fi
  path="$(realpath "$1")"
  if [[ "$path" == "$repo/"* ]]; then
    echo "$2 必须位于仓库外" >&2
    return 1
  fi
  printf '%s' "$path"
}

keystore="$(external_file "${T2_ANDROID_KEYSTORE:-}" T2_ANDROID_KEYSTORE)"
password="$(external_file "${T2_ANDROID_KEYSTORE_PASSWORD_FILE:-}" T2_ANDROID_KEYSTORE_PASSWORD_FILE)"
args=(--ks "$keystore" --ks-pass "file:$password")
if [[ -n "${T2_ANDROID_KEY_PASSWORD_FILE:-}" ]]; then
  key_password="$(external_file "$T2_ANDROID_KEY_PASSWORD_FILE" T2_ANDROID_KEY_PASSWORD_FILE)"
  args+=(--key-pass "file:$key_password")
fi
if [[ -n "${T2_ANDROID_KEY_ALIAS:-}" ]]; then
  args+=(--ks-key-alias "$T2_ANDROID_KEY_ALIAS")
fi
if [[ -n "${T2_ANDROID_KEYSTORE_TYPE:-}" ]]; then
  args+=(--ks-type "$T2_ANDROID_KEYSTORE_TYPE")
fi
if [[ -n "${T2_ANDROID_SIGNING_LINEAGE:-}" ]]; then
  lineage="$(external_file "$T2_ANDROID_SIGNING_LINEAGE" T2_ANDROID_SIGNING_LINEAGE)"
  previous="$(external_file "${T2_ANDROID_PREVIOUS_KEYSTORE:-}" T2_ANDROID_PREVIOUS_KEYSTORE)"
  previous_password="$(external_file "${T2_ANDROID_PREVIOUS_PASSWORD_FILE:-}" T2_ANDROID_PREVIOUS_PASSWORD_FILE)"
  previous_alias="${T2_ANDROID_PREVIOUS_KEY_ALIAS:?请设置原证书的签名库别名}"
  rotation_sdk="${T2_ANDROID_ROTATION_MIN_SDK:?请设置启用新证书轮换的最低 SDK}"
  args=(--ks "$previous" --ks-pass "file:$previous_password" --ks-key-alias "$previous_alias"
    --next-signer "${args[@]}" --lineage "$lineage" --rotation-min-sdk-version "$rotation_sdk"
    --v4-signing-enabled false)
fi

zipalign="$(dirname "$apksigner")/zipalign"
if [[ ! -x "$zipalign" ]]; then
  echo '签名需要与 apksigner 同目录的 zipalign' >&2
  exit 1
fi
temporary="$(mktemp -d "${TMPDIR:-/tmp}/t2-apk-align.XXXXXX")"
trap 'rm -f "$temporary/aligned.apk"; rmdir "$temporary"' EXIT
"$zipalign" -P 16 4 "$apk" "$temporary/aligned.apk"
"$apksigner" sign "${args[@]}" --out "$artifact" "$temporary/aligned.apk" </dev/null
