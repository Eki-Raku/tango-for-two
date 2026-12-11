#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 4 || ( "$1" != macos && "$1" != android ) ]]; then
  echo '用法：npm --prefix app run candidate -- <macos|android> <提交> <新输出目录> <目标 HTTPS 地址>' >&2
  exit 2
fi
platform="$1"
repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
output="$3"
commit="$(git -C "$repo" rev-parse --verify --end-of-options "$2^{commit}")"
backend="$(cd "$repo" && node --input-type=module -e '
  import { resolveFrontendBackendUrl } from "./frontend/scripts/frontend-backend-config.mjs";
  import { validatePackagedBackendUrl } from "./app/scripts/build-tauri-frontend.mjs";
  import { officialRoot } from "./app/scripts/official-root.mjs";
  const value = process.argv[1];
  if (!value?.trim()) throw new Error("必须显式提供目标 HTTPS 地址");
  if (/[?#]/.test(value)) throw new Error("目标地址不能包含查询参数或片段");
  const root = officialRoot();
  if (validatePackagedBackendUrl(resolveFrontendBackendUrl({env:{VITE_T2_BACKEND_URL:value}})) !== root) {
    throw new Error("目标 HTTPS 地址必须与官方根域一致");
  }
  process.stdout.write(root);
' -- "$4")"
export VITE_T2_BACKEND_URL="$backend"
export T2_OFFICIAL_ROOT_DOMAIN="${backend#https://}"
mkdir "$output"
output="$(cd "$output" && pwd -P)"
mkdir "$output/source" "$output/artifacts"
git -C "$repo" archive "$commit" | tar -x -C "$output/source"

export T2_BUILD_COMMIT="$commit"
export CARGO_TARGET_DIR="$output/target"
source_dir="$output/source"
export CARGO_ENCODED_RUSTFLAGS="$(node "$source_dir/app/scripts/release-rustflags.mjs" "$source_dir" "$CARGO_TARGET_DIR")"
npm ci --prefix "$source_dir/frontend"
npm ci --prefix "$source_dir/app"
cd "$source_dir/app"
node scripts/prepare-public-brand.mjs production
config=src-tauri/tauri.brand.conf.json
expected_id="$(node -p 'require(process.argv[1]).desktop_identifier' "$source_dir/config/public-brand.json")"
if [[ "$platform" == macos ]]; then
  if [[ "${T2_MACOS_ADHOC:-0}" == 1 ]]; then
    unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD KEYCHAIN_PASSWORD
    unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_PATH
    export APPLE_SIGNING_IDENTITY=-
  fi
  updater_key="${T2_UPDATER_SIGNING_KEY:-$HOME/Library/Application Support/T2 Release Signing/t2-updater.key}"
  updater_key="$(realpath "$updater_key")"
  if [[ "$updater_key" == "$repo/"* || ! -f "$updater_key" || ! -O "$updater_key" ||
        "$(stat -f %Lp "$updater_key")" != 600 || ! -s "$updater_key.pub" ]]; then
    echo '更新签名须使用仓库外的用户私有密钥文件（0600）和对应公钥' >&2
    exit 1
  fi
  export T2_UPDATE_PUBLIC_KEY="$(cat "$updater_key.pub")"
  export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"
  npm run tauri -- build --bundles app --config "$config"
  (cd "$source_dir/frontend" && node scripts/audit-build-target.mjs game-app)
  app_bundle="$CARGO_TARGET_DIR/release/bundle/macos/Tango for Two.app"
  export T2_CANDIDATE_VERSION="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app_bundle/Contents/Info.plist")"
  export T2_CANDIDATE_ARCH="$(uname -m)"
  bash "$source_dir/app/scripts/verify-macos-candidate.sh" "$app_bundle" "$expected_id" "$output/artifacts"
  export T2_CANDIDATE_IDENTIFIER="$expected_id"
  python3 "$source_dir/app/scripts/verify-release-privacy.py" "$app_bundle/Contents/MacOS/t2-desktop" "$app_bundle/Contents/Info.plist"
  mkdir "$output/dmg-root"
  ditto "$app_bundle" "$output/dmg-root/Tango for Two.app"
  ln -s /Applications "$output/dmg-root/Applications"
  basename="Tango-for-Two-$T2_CANDIDATE_VERSION-macOS-$T2_CANDIDATE_ARCH"
  hdiutil create -volname 'Tango for Two' -srcfolder "$output/dmg-root" -format UDZO \
    "$output/artifacts/$basename.dmg"
  archive="$output/artifacts/$basename.app.tar.gz"
  COPYFILE_DISABLE=1 tar -czf "$archive" -C "$output/dmg-root" 'Tango for Two.app'
  npm run tauri -- signer sign --private-key-path "$updater_key" "$archive" >/dev/null
  test -s "$archive.sig"
else
  npm run tauri -- android init --skip-targets-install --config "$config"
  npm run tauri -- android build --apk --target aarch64 --config "$config"
  (cd "$source_dir/frontend" && node scripts/audit-build-target.mjs game-app)
  node "$source_dir/app/scripts/verify-android-jni.mjs" src-tauri/gen/android "$CARGO_TARGET_DIR"
  apk_root="src-tauri/gen/android/app/build/outputs/apk"
  apksigner_bin="${APKSIGNER:-$(command -v apksigner || true)}"
  aapt_bin="$(command -v aapt || true)"
  sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
  if [[ -z "$apksigner_bin" && -n "$sdk" && -d "$sdk/build-tools" ]]; then
    apksigner_bin="$(find "$sdk/build-tools" -maxdepth 2 -name apksigner -perm -111 | sort -V | tail -n 1 || true)"
  fi
  if [[ -z "$aapt_bin" && -n "$sdk" && -d "$sdk/build-tools" ]]; then
    aapt_bin="$(find "$sdk/build-tools" -maxdepth 2 -name aapt -perm -111 | sort -V | tail -n 1 || true)"
  fi
  if [[ -z "$aapt_bin" ]]; then
    echo '未找到 Android SDK 的 aapt，无法校验候选包标识' >&2
    exit 1
  fi
  apk_list="$output/android-apks.txt"
  find "$apk_root" -path '*/release/*.apk' -type f | sort > "$apk_list"
  copied=0
  while IFS= read -r apk; do
    metadata="$("$aapt_bin" dump badging "$apk")"
    apk_id="$(awk -F "'" '/^package: name=/{print $2}' <<< "$metadata")"
    if [[ -z "$expected_id" || "$apk_id" != "$expected_id" ]]; then
      printf 'Android 候选包标识不符：预期 %s，实际 %s\n' "$expected_id" "$apk_id" >&2
      exit 1
    fi
    export T2_CANDIDATE_IDENTIFIER="$apk_id"
    export T2_CANDIDATE_VERSION="$(awk -F "'" '/^package: name=/{print $6}' <<< "$metadata")"
    export T2_CANDIDATE_VERSION_CODE="$(awk -F "'" '/^package: name=/{print $4}' <<< "$metadata")"
    export T2_CANDIDATE_ARCH=arm64
    grep -Eq "^native-code: 'arm64-v8a'[[:space:]]*$" <<< "$metadata"
    artifact="$output/artifacts/Tango-for-Two-$T2_CANDIDATE_VERSION-Android-arm64.apk"
    if [[ "${T2_ALLOW_UNSIGNED_ANDROID:-0}" == "1" ]]; then
      artifact="${artifact%.apk}-unsigned.apk"
    fi
    if [[ -e "$artifact" ]]; then
      echo '生成工程包含重名 APK，无法确定候选文件' >&2
      exit 1
    fi
    if [[ "${T2_ALLOW_UNSIGNED_ANDROID:-0}" != "1" ]]; then
      if [[ -z "$apksigner_bin" ]]; then
        echo "apksigner not found; set ANDROID_HOME/APKSIGNER or T2_ALLOW_UNSIGNED_ANDROID=1" >&2
        exit 1
      fi
      if [[ "$apk" == *-unsigned.apk ]]; then
        bash "$repo/app/scripts/sign-android-candidate.sh" "$repo" "$apksigner_bin" "$apk" "$artifact"
      else
        cp "$apk" "$artifact"
      fi
      "$apksigner_bin" verify --print-certs "$artifact" > "${artifact%.apk}-signature.txt"
    else
      cp "$apk" "$artifact"
    fi
    python3 "$source_dir/app/scripts/verify-release-privacy.py" "$artifact"
    copied=$((copied + 1))
  done < "$apk_list"
  if [[ "$copied" -eq 0 ]]; then
    echo "No signed Android release APK found under $apk_root" >&2
    exit 1
  fi
fi

built_frontend="$source_dir/frontend/build-game-app/client"
node "$source_dir/app/scripts/record-native-candidate.mjs" "$platform" "$commit" "$backend" "$built_frontend" "$CARGO_TARGET_DIR" "$output/artifacts"
cp "$built_frontend/t2-build-version.json" "$output/artifacts/"
cd "$output/artifacts"
if [[ "$platform" == macos ]]; then
  files=(*.dmg *.app.tar.gz *.app.tar.gz.sig)
else
  files=(*.apk)
fi
[[ -f "${files[0]}" ]]
shasum -a 256 "${files[@]}" t2-candidate.json t2-build-version.json > SHA256SUMS

if [[ "${T2_KEEP_CANDIDATE_TARGET:-0}" != 1 ]]; then
  candidate_target="$output/target"
  if [[ -L "$candidate_target" || ! -d "$candidate_target" ||
        "$(realpath "$candidate_target")" != "$candidate_target" ]]; then
    printf '拒绝清理异常的候选构建目录：%s\n' "$candidate_target" >&2
    exit 1
  fi
  rm -rf -- "$candidate_target"
fi
