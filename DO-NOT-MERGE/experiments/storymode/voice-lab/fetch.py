"""Fetch only the model files pinned by this experiment, outside the checkout."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
from urllib.request import urlopen

root = Path(os.environ.get("T2_VOICE_CACHE", Path.home() / ".cache" / "t2-voice"))
manifest = json.loads(Path(__file__).with_name("models.json").read_text(encoding="utf8"))


def valid(path, expected):
    if not path.is_file():
        return False
    with path.open("rb") as src:
        return hashlib.file_digest(src, "sha256").hexdigest() == expected


def fetch(name, check):
    folder = root / name
    for rel, sha in manifest[name].items():
        dest = folder / rel
        if valid(dest, sha):
            continue
        if check:
            raise RuntimeError(f"Missing or changed: {name}/{rel}")
        dest.parent.mkdir(parents=True, exist_ok=True)
        temp = dest.with_suffix(dest.suffix + ".partial")
        with (
            urlopen(
                f"https://www.modelscope.cn/models/Qwen/{name}/resolve/master/{rel}", timeout=120
            ) as response,
            temp.open("wb") as out,
        ):
            shutil.copyfileobj(response, out)
        if not valid(temp, sha):
            raise RuntimeError(f"SHA256 mismatch: {name}/{rel}. Check upstream revision.")
        temp.replace(dest)
    if not check:
        (folder / "t2_checksums.json").write_text(
            json.dumps(manifest[name], indent=2), encoding="utf8"
        )
    print(name, "OK")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("models", nargs="+", choices=list(manifest))
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    for name in args.models:
        fetch(name, args.check)
