"""Match the first five search URLs against the retained local corpus evidence."""

import csv
import hashlib
import json
import re
import sys
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import SplitResult, quote, urlsplit


COVERAGE = Path(__file__).resolve().parent
LANGUAGES = {"中文", "英文", "日文"}
BWIKI_SITES = {
    "明日方舟": "arknights",
    "原神": "ys",
    "崩坏：星穹铁道": "sr",
    "崩坏星穹铁道": "sr",
    "星穹铁道": "sr",
}
TRACKING = {"utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id"}
JAINA = re.compile(
    r"/(?:ptr/)?(?:(?:en|cn|fr|de|es|it|pt|ru|ko)/)?npc=154466"
    r"(?:/(?:[a-zA-Z0-9-]|%[89A-F][0-9A-F])+)?"
)


@dataclass
class Group:
    page: SplitResult | None
    clips: dict[SplitResult, set[str]]


def url_key(raw):
    if not isinstance(raw, str) or any(ch.isspace() or ch == "\\" for ch in raw):
        return None
    try:
        url = urlsplit(raw)
    except ValueError:
        return None
    host = url.hostname
    if url.scheme != "https" or not host or url.netloc.lower() != host or not url.path:
        return None

    # Preserve encoded delimiters and selectors, including Clip.Cafe's /t/<n>.
    path = quote(url.path, safe="/%:@!$&'()*+,;=")

    def normalize_escape(match):
        char = chr(int(match[0][1:], 16))
        if re.fullmatch(r"[a-zA-Z0-9._~-]", char):
            return char
        return match[0].upper()

    path = re.sub(r"%[0-9a-fA-F]{2}", normalize_escape, path)
    if host in {"clip.cafe", "wiki.biligame.com", "wowhead.com", "www.wowhead.com",
                "overwatchitemtracker.com"} and path.endswith("/") and len(path) > 1:
        path = path[:-1]
    query = "&".join(part for part in url.query.split("&") if part.partition("=")[0] not in TRACKING)
    return url._replace(netloc=host, path=path, query=query)


def game_page(url, name, work):
    if url is None or url.query:
        return url
    if url.netloc in {"wowhead.com", "www.wowhead.com"} and JAINA.fullmatch(url.path):
        # The local source verifies this specific retail NPC, including its PTR URL.
        return url._replace(netloc="www.wowhead.com", path="/npc=154466", fragment="")
    site = BWIKI_SITES.get(work)
    if url.netloc != "wiki.biligame.com" or not site:
        return url

    # The exact character title and voice-page aliases used by discovery.pages.
    prefix = "/" + site + "/" + quote(name)
    aliases = ("", "语音", "/语音", "/语音记录", "/默认/中文-普通话")
    if url.path not in {prefix + quote(suffix) for suffix in aliases}:
        return url
    voice_page = {"arknights": aliases[4], "ys": aliases[1], "sr": aliases[2]}[site]
    return url._replace(path=prefix + quote(voice_page), fragment="")


def read_object(path):
    try:
        value = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def table(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream, delimiter="\t"))


def hash_matches(path, digest):
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        return False
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest() == digest
    except OSError:
        return False


def reviewed_clips(coverage):
    p1 = coverage / "p1"
    review = p1 / "review"
    approved = read_object(review / "approved.json")
    clips = defaultdict(set)
    if not (coverage / "cuts.tsv").exists() and not approved:
        return clips
    for cut in table(coverage / "cuts.tsv"):
        clip_id = cut["clip"]
        if clip_id not in approved or not re.fullmatch(r"[AF][1-6](?:v|_)\d+", clip_id):
            continue
        meta = read_object(review / f"{clip_id}.json")
        digest = approved[clip_id]
        source = url_key(meta.get("source"))
        if (source is not None and cut == meta.get("spec") and digest == meta.get("digest")
                and hash_matches(review / f"{clip_id}.wav", digest)
                and hash_matches(p1 / f"{clip_id}.wav", meta.get("raw"))):
            clips[clip_id[:2], cut["language"]].add((source, digest))
    return clips


def receipt_groups(private, ident, name, work, reviewed):
    # Match discovery.key without importing its audio or network dependencies.
    key = hashlib.sha256(json.dumps(("search-v4", name, work), ensure_ascii=False).encode()).hexdigest()[:32]
    receipt = read_object(private / f"{key}.json")
    if (receipt.get("name"), receipt.get("work")) != (name, work):
        return
    search = receipt.get("evidence", {})
    if type(search.get("calls")) is not int or search["calls"] < 1:
        return
    leads = {url for raw in search.get("urls", []) if (url := url_key(raw)) is not None}
    if not leads:
        return

    is_game = ident.startswith("G")
    game_leads = {game_page(url, name, work) for url in leads} if is_game else set()
    for group in receipt.get("groups", []):
        lang = group.get("language")
        if lang not in LANGUAGES:
            continue
        page = game_page(url_key(group.get("page")), name, work) if is_game else None
        if is_game and page not in game_leads:
            continue

        clips = defaultdict(set)
        for clip in group.get("clips", []):
            clip_id = clip.get("id", "")
            source = url_key(clip.get("source"))
            digest = clip.get("digest")
            if source is None or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{32}", clip_id):
                continue
            if not is_game and (source, digest) not in reviewed.get((ident, lang), ()):
                continue
            if hash_matches(private / "audio" / f"{clip_id}.wav", digest):
                clips[source].add(digest)
        if clips:
            yield lang, Group(page, dict(clips))


def load_evidence(coverage=COVERAGE):
    private = coverage.parent / "voice-studio" / "private"
    samples = {row["id"]: (row["name"], row["work"]) for row in table(coverage / "sample.tsv")}
    reviewed = reviewed_clips(coverage)
    groups = defaultdict(list)
    for ident, (name, work) in samples.items():
        for lang, group in receipt_groups(private, ident, name, work, reviewed):
            groups[ident, lang].append(group)
    return samples, groups


def match_results(rows, samples, groups):
    """Count unique matched URLs and audio hashes, with qualification per group."""
    results = []
    for row in rows:
        ident, lang = row["id"], row["lang"]
        urls = {url for raw in row["urls"][:5] if (url := url_key(raw)) is not None}
        name, work = samples.get(ident, ("", ""))
        matched_clips, matched_urls = set(), set()
        qualified = False
        for group in groups.get((ident, lang), ()):
            sources = urls & group.clips.keys()
            hits = set(sources)
            if group.page is not None:
                page_hits = {url for url in urls if game_page(url, name, work) == group.page}
                if page_hits:
                    hits.update(page_hits)
                    sources = group.clips.keys()
            digests = {digest for source in sources for digest in group.clips[source]}
            matched_clips.update(digests)
            matched_urls.update(hits)
            qualified |= len(digests) >= 2 and len(sources) >= 2
        results.append(dict(id=ident, lang=lang, arm=row["arm"], matched_clips=len(matched_clips),
                            matched_urls=len(matched_urls), qualified=qualified))
    return results


def main():
    rows = json.loads((COVERAGE / "control_raw.json").read_text(encoding="utf-8-sig"))
    if not isinstance(rows, list):
        raise ValueError("control_raw.json 必须是对象数组")
    return match_results(rows, *load_evidence())


if __name__ == "__main__":
    try:
        print(json.dumps(main(), indent=2))
    except (OSError, ValueError, KeyError, TypeError) as error:
        sys.exit(f"match_control: {error}")
