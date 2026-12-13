"""Recheck supported BWIKI links in the recorded top five without saving any audio."""
import hashlib
import io
import json
import re
import sys
import time
from pathlib import Path

import numpy as np
import soundfile as sf
from control import HERE
from match_control import table

sys.path.insert(0, str(HERE.parent / "voice-studio"))
import discovery


def get_page(page):
    for attempt in range(3):
        try:
            return discovery.get(page, 5_000_000).decode("utf8")
        except OSError as exc:
            if attempt == 2 or getattr(exc, "code", 0) in (401, 403, 404, 429):
                raise
            time.sleep(1 + attempt)


def count(site, html, language):
    seen, hashes = set(), set()
    errors = 0
    for lang, text, url in discovery.rows(site, html):
        if lang != language or not text or url in seen:
            continue
        if not re.fullmatch(r"https://patchwiki\.biligame\.com/images/" + re.escape(site)
                            + r"/[a-zA-Z0-9_/.-]+\.(?:ogg|mp3|wav)", url) or ".." in url:
            continue
        seen.add(url)
        try:
            with sf.SoundFile(io.BytesIO(discovery.get(url, 4_500_000))) as f:
                if (f.channels not in (1, 2) or f.samplerate not in (16000, 22050, 24000, 32000, 44100, 48000)
                        or not 1.25 <= f.frames / f.samplerate <= 18):
                    continue
                samples = f.read(dtype="float32", always_2d=True).mean(axis=1)
                samples = discovery.resample_poly(samples, 24000, f.samplerate)
                if np.isfinite(samples).all() and np.max(np.abs(samples)) >= 0.01:
                    pcm = np.clip(samples * 32768, -32768, 32767).astype("<i2")
                    hashes.add(hashlib.sha256(pcm.tobytes()).digest())
        except (OSError, RuntimeError, ValueError):
            errors += 1
        if len(hashes) >= 2 or len(seen) >= 100:
            break
    return len(hashes), errors


def run(path):
    targets = {r["id"]: r for r in table(HERE / "sample.tsv")}
    pages = {}
    for r in json.loads(path.read_text(encoding="utf-8-sig")):
        if r["id"] not in ("G4", "G5", "G6"):
            continue
        target = targets[r["id"]]
        for page, site in discovery.pages(target["name"], target["work"], r["urls"][:5]).items():
            versions = pages.setdefault((page, site), {})
            versions.setdefault((r["id"], r["lang"]), []).append(r["arm"])
    for (page, site), versions in pages.items():
        try:
            html = get_page(page)
        except OSError as exc:
            print(site, "page unavailable", getattr(exc, "code", type(exc).__name__))
            continue
        for (ident, lang), arms in versions.items():
            valid, errors = count(site, html, lang)
            print(ident, lang, arms, "distinct", valid, "read errors", errors)


if __name__ == "__main__":
    run(Path(sys.argv[1]))
