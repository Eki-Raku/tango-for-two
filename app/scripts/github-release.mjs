export const githubRepository = "Eki-Raku/tango-for-two";
export const manifestName = "stable.json";

const suffixes = {
  "darwin-aarch64": "macOS-arm64.app.tar.gz",
  "darwin-x86_64": "macOS-x86_64.app.tar.gz",
  "android-aarch64": "Android-arm64.apk",
  "windows-x86_64-nsis": "Windows-x64-setup.exe",
  "windows-x86_64-msi": "Windows-x64.msi",
};

export function releaseAssetName(version, platform) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) || !Object.hasOwn(suffixes, platform)) {
    throw new Error("发布附件需要稳定版本和受支持的平台");
  }
  return `Tango-for-Two-${version}-${suffixes[platform]}`;
}

export function releaseAssetUrl(version, name) {
  return `https://github.com/${githubRepository}/releases/download/v${version}/${name}`;
}
