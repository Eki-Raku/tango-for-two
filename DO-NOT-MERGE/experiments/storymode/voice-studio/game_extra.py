"""Public, source-scoped game dialogue for the local voice studio."""

import hashlib
import io
import json
import re
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPException
from time import monotonic
from urllib.request import HTTPRedirectHandler, Request, build_opener

import av
import numpy as np


RATE = 24_000
MIN_SAMPLES = 30_000
MAX_SAMPLES = 432_000
TIMEOUT = 5
PAGE_BYTES = 1_000_000
AUDIO_BYTES = 2_000_000
MAX_CLIPS = 12
TRACER_PAGE = "https://overwatchitemtracker.com/sounds/?hero=tracer"
TRACER_DATA = "https://overwatchitemtracker.com/sounds/data/"
TRACER_MAP = TRACER_DATA + "mappedVoicelines.json"
TRACER_ITEMS = TRACER_DATA + "items.json"
TRACER_AUDIO = (
    "https://raw.githubusercontent.com/Overwatch-Item-Tracker/sounds/master/sounds/tracer/"
)
JAINA_PAGE = "https://www.wowhead.com/ptr/npc=154466/jaina-proudmoore"
JAINA_FILE = r"VO_801_Lady_Jaina_Proudmoore_\d{2}_F"
JAINA_AUDIO = re.compile(
    r"https://wow\.zamimg\.com/sound-ids/live/enus/\d{2}/\d+/"
    + JAINA_FILE + r"\.ogg"
)
TRACER_AUDIO_PATTERN = re.compile(re.escape(TRACER_AUDIO) + r"tracer-[0-9A-F]{12}\.ogg")


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _get(url, limit):
    if url not in (TRACER_MAP, TRACER_ITEMS, JAINA_PAGE) and not (
        TRACER_AUDIO_PATTERN.fullmatch(url) or JAINA_AUDIO.fullmatch(url)
    ):
        raise ValueError("URL outside the game source allowlist")
    deadline = monotonic() + TIMEOUT
    request = Request(url, headers={
        "User-Agent": "T2VoiceLab/0.1 (local audio evaluation)",
        "Accept-Encoding": "identity",
    })
    with build_opener(_NoRedirect).open(request, timeout=TIMEOUT) as response:
        length = response.headers.get("Content-Length")
        if response.status != 200 or (length is not None and int(length) > limit):
            raise ValueError("Unexpected response status or size")
        body = bytearray()
        while monotonic() < deadline:
            chunk = response.read1(min(65_536, limit + 1 - len(body)))
            if monotonic() >= deadline:
                break
            if not chunk:
                return bytes(body)
            body.extend(chunk)
            if len(body) > limit:
                raise ValueError("Response exceeds byte limit")
    raise TimeoutError("Response exceeded time limit")


def _tracer_rows():
    # The viewer's original Overwatch repository publishes the files separately.
    mapping = json.loads(_get(TRACER_MAP, PAGE_BYTES))["tracer"]
    items = json.loads(_get(TRACER_ITEMS, PAGE_BYTES))["tracer"]["items"]["voicelines"]
    labels = {item["id"]: item["name"] for item in items}
    for sound_id, item_id in mapping.items():
        if re.fullmatch(r"[0-9A-F]{12}", sound_id) and item_id in labels:
            yield labels[item_id], f"{TRACER_AUDIO}tracer-{sound_id}.ogg"


def _jaina_rows():
    page = _get(JAINA_PAGE, PAGE_BYTES).decode("utf-8")
    match = re.search(r"new Listview\(\{template: 'sound', id: 'sounds', [^\n]*?\bdata:\s*", page)
    if not match:
        return
    entries, _ = json.JSONDecoder().raw_decode(page, match.end())
    for entry in entries:
        # Use the Battle for Azeroth greetings and their original file labels.
        if entry.get("activity") != "Greeting":
            continue
        for item in entry.get("files", []):
            label, url = item.get("title", ""), item.get("url", "")
            if re.fullmatch(JAINA_FILE, label) and url.endswith(f"/{label}.ogg"):
                yield label, url


def _decode(data):
    if not data.startswith(b"OggS"):
        return None
    resampler = av.AudioResampler(format="fltp", layout="mono", rate=RATE)
    chunks = []
    count = 0
    with av.open(io.BytesIO(data), format="ogg") as container:
        if len(container.streams) != 1 or len(container.streams.audio) != 1:
            return None
        for frame in container.decode(audio=0):
            for chunk in resampler.resample(frame):
                count += chunk.samples
                if count > MAX_SAMPLES:
                    return None
                chunks.append(chunk.to_ndarray()[0])
        if not chunks:
            return None
        chunks.extend(chunk.to_ndarray()[0] for chunk in resampler.resample(None))
    pcm = np.concatenate(chunks)
    if MIN_SAMPLES <= pcm.size <= MAX_SAMPLES and np.isfinite(pcm).all():
        if np.max(np.abs(pcm)) >= 0.01:
            return pcm
    return None


def _clip(candidate):
    label, url = candidate
    try:
        pcm = _decode(_get(url, AUDIO_BYTES))
    except (ValueError, OSError, HTTPException, av.FFmpegError):
        return None
    if pcm is not None:
        return {"text": label, "source": url, "pcm": pcm}
    return None


def groups(name, work, urls) -> list[dict]:
    """Return verified groups for exact character/work pairs found in search."""
    name = name.strip().casefold()
    work = work.strip().strip("《》").casefold()
    if name in {"猎空", "tracer"} and work in {
        "守望先锋", "守望先锋（2016）", "overwatch", "overwatch (2016)",
    }:
        page, rows = TRACER_PAGE, _tracer_rows
    elif name in {"吉安娜", "吉安娜·普罗德摩尔", "jaina proudmoore"} and work in {
        "魔兽世界", "world of warcraft", "魔兽世界：争霸艾泽拉斯",
        "world of warcraft: battle for azeroth",
    }:
        page, rows = JAINA_PAGE, _jaina_rows
    else:
        return []
    if page not in urls:
        return []
    try:
        candidates = list(dict.fromkeys(
            (label, url) for label, url in rows() if isinstance(label, str) and label.strip()
        ))[:24]
    except (ValueError, OSError, HTTPException, KeyError, TypeError, AttributeError):
        return []
    clips = []
    seen_labels = set()
    seen_pcm = set()
    with ThreadPoolExecutor(max_workers=6) as pool:
        for clip in pool.map(_clip, candidates):
            if clip is None:
                continue
            label = clip["text"].casefold()
            digest = hashlib.sha256(clip["pcm"].tobytes()).digest()
            if label in seen_labels or digest in seen_pcm:
                continue
            seen_labels.add(label)
            seen_pcm.add(digest)
            clips.append(clip)
            if len(clips) == MAX_CLIPS:
                break
    if len(clips) < 2:
        return []
    return [{"page": page, "language": "英文", "translated": False, "clips": clips}]
