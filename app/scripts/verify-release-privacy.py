"""拒绝发布程序中可还原到本地构建账号的路径或标识。"""
import argparse
import os
from pathlib import Path
import re
import sys
from zipfile import ZipFile


ENCODINGS = ("utf-8", "utf-16-le", "utf-16-be")
PATH_PREFIXES = ("/Users/", "/home/", r"\Users" + "\\")
PATH_PREFIX = {
    encoding: re.compile(b"|".join(re.escape(prefix.encode(encoding)) for prefix in PATH_PREFIXES), re.I)
    for encoding in ENCODINGS
}
ACCOUNT_SEGMENT = re.compile(r"[^\0\r\n/\\]{1,128}[/\\]")


def private_markers():
    # 只在进程内取构建账号。额外旧标识可从仓库外的私有验收文件提供。
    accounts = {Path.home().name, *(os.environ.get(key, "") for key in ("USER", "USERNAME", "LOGNAME"))}
    names = {name for name in accounts if len(name) >= 5}
    source = os.environ.get("T2_RELEASE_PRIVACY_MARKERS_FILE")
    if source:
        names.update(line.strip() for line in Path(source).read_text(encoding="utf-8").splitlines() if line.strip())
    return [re.compile(re.escape(name.encode(encoding)), re.I) for name in names for encoding in ENCODINGS]


def exposed(payload, markers):
    if any(marker.search(payload) for marker in markers):
        return True
    for encoding, prefixes in PATH_PREFIX.items():
        for prefix in prefixes.finditer(payload):
            # 仅解码前缀之后的短片段。Android 资源的 UTF-16 字符串可能从奇数偏移开始。
            start = prefix.end()
            segment = payload[start:start + 4 * 129].decode(encoding, errors="replace")
            if ACCOUNT_SEGMENT.match(segment):
                return True
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("paths", type=Path, nargs="+", help="原生主程序、已签名 APK 或发布清单")
    options = parser.parse_args()
    markers = private_markers()
    for path in options.paths:
        if path.suffix == ".apk":
            with ZipFile(path) as archive:
                if any(exposed(entry.filename.encode(), markers) or exposed(archive.read(entry), markers)
                       for entry in archive.infolist() if not entry.is_dir()):
                    sys.exit("Android 发布包仍含本机用户路径或标识。")
        elif exposed(path.read_bytes(), markers):
            sys.exit("发布产物仍含本机用户路径或标识。")
    print("发布隐私检查通过。")


if __name__ == "__main__":
    main()
