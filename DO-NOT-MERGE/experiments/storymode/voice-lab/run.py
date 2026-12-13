"""Offline T2 voice experiment. Run one model per process to release memory."""

from pathlib import Path
import os, sys, json, hashlib, argparse, unicodedata
from lines import voices, lines, direction

ap = argparse.ArgumentParser()
ap.add_argument("job", choices=["small", "large", "base", "asr"])
ap.add_argument("cases", nargs="*")
ap.add_argument("--device", default="cuda:0", choices=["cuda:0", "cpu"])
ap.add_argument("--solo", action="store_true")
ap.add_argument("--repeat", action="store_true", help="Use a separate folder for a second pass")
args = ap.parse_args()
root = Path(os.getenv("T2_VOICE_CACHE", Path.home() / ".cache" / "t2-voice"))
os.environ.update(
    HF_HUB_OFFLINE="1",
    TRANSFORMERS_OFFLINE="1",
    HF_HOME=str(root / "hf"),
    HF_HUB_DISABLE_PROGRESS_BARS="1",
    TOKENIZERS_PARALLELISM="false",
)
if args.job == "asr":
    sys.path.insert(0, str(root / "asr-overlay"))
import torch, soundfile as sf, numpy as np, transformers
from time import perf_counter as clock

torch.set_num_threads(6)
gpu = args.device.startswith("cuda")
if gpu:
    assert torch.cuda.is_available()
    print("free MiB", torch.cuda.mem_get_info()[0] >> 20)
out = Path(__file__).resolve().parent / ("repeat" if args.repeat else "results")
out.mkdir(exist_ok=True)


def save(name, row):
    file = out / (name + ".json")
    f = file.with_suffix(".tmp")
    f.write_text(json.dumps(row, ensure_ascii=False, indent=2), encoding="utf-8")
    f.replace(file)


def read(name):
    return json.loads((out / (name + ".json")).read_text(encoding="utf-8"))


def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def sync():
    if gpu:
        torch.cuda.synchronize()
    return clock()


def start():
    if gpu:
        torch.cuda.reset_peak_memory_stats()
    return sync()


def memory():
    if gpu:
        return dict(
            peak_MiB=torch.cuda.max_memory_allocated() >> 20,
            reserved_MiB=torch.cuda.max_memory_reserved() >> 20,
        )
    return {}


models = dict(
    small="Qwen3-TTS-12Hz-0.6B-CustomVoice",
    large="Qwen3-TTS-12Hz-1.7B-CustomVoice",
    base="Qwen3-TTS-12Hz-0.6B-Base",
    asr="Qwen3-ASR-0.6B",
)
name = models[args.job]
assert (root / name / "t2_checksums.json").is_file()
if args.job == "asr":
    from qwen_asr import Qwen3ASRModel as Model

    kw = dict(max_inference_batch_size=3, max_new_tokens=256)
else:
    from qwen_tts import Qwen3TTSModel as Model

    kw = {}
t = start()
model = Model.from_pretrained(
    str(root / name),
    device_map=args.device,
    dtype=torch.bfloat16 if gpu else torch.float32,
    attn_implementation="sdpa",
    local_files_only=True,
    **kw,
)
info = dict(
    model=name,
    device=torch.cuda.get_device_name() if gpu else "CPU",
    torch=torch.__version__,
    transformers=transformers.__version__,
    load_s=round(sync() - t, 3),
)
print(info, memory())


def norm(s):
    return "".join(c for c in unicodedata.normalize("NFKC", s).lower() if c.isalnum()).replace(
        "12", "十二"
    )


def distance(x, y):
    d = list(range(len(y) + 1))
    for a in x:
        e = [d[0] + 1]
        for j, b in enumerate(y):
            e.append(min(e[-1] + 1, d[j + 1] + 1, d[j] + (a != b)))
        d = e
    return d[-1]


def recognize():
    silence = out / "silence.wav"
    if not silence.exists():
        sf.write(silence, np.zeros(48000), 24000)
    for p in sorted(out.glob("*.wav")):
        if p.stem == "silence":
            text = ""
        else:
            if not p.with_suffix(".json").exists():
                continue
            ref = read(p.stem)
            assert ref["sha256"] == digest(p)
            text = ref["text"]
        key = p.stem + ".asr"
        if (out / (key + ".json")).exists() and read(key)["sha256"] == digest(p):
            continue
        t = start()
        r = model.transcribe(audio=str(p), language=None)[0]
        elapsed = round(sync() - t, 3)
        row = dict(
            **info,
            **memory(),
            elapsed_s=elapsed,
            language=r.language,
            text=r.text,
            sha256=digest(p),
            edits=distance(norm(text), norm(r.text)),
            n=len(norm(text)),
        )
        save(key, row)
        print(p.stem, elapsed, r.language, r.text, row["edits"])


def at(v, i):
    return v[i] if isinstance(v, list) else v


def speak(case, ids):
    keys = [f"{args.job}-{case}-{i}" for i in ids]
    inputs = [at(lines[case], i) for i in ids]
    instr = (
        [at(direction.get(case, ""), i) for i in ids] if args.job == "large" else [""] * len(ids)
    )
    lang = "Chinese"
    seed = 812 + ids[0]

    def current(k, j):
        if not (out / (k + ".json")).exists() or not (out / (k + ".wav")).exists():
            return False
        old = read(k)
        return (
            old["text"] == inputs[j]
            and old["speaker"] == voices[ids[j]]
            and old["direction"] == instr[j]
            and old["batch"] == keys
            and old["seed"] == seed
            and old["model"] == name
            and old["lang"] == lang
            and old["sha256"] == digest(out / (k + ".wav"))
            and (
                not old["reference"] or old["reference"] == digest(out / f"small-chat-{ids[j]}.wav")
            )
        )

    if all(current(k, j) for j, k in enumerate(keys)):
        print("cached", keys)
        return
    torch.manual_seed(seed)
    kw = dict(
        text=inputs,
        language=[lang] * len(ids),
        non_streaming_mode=True,
        max_new_tokens=560 if case == "story" else 165,
    )
    ref = None
    if args.job == "base":
        assert len(ids) == 1
        k = "small-chat-" + str(ids[0])
        ref = read(k)
        assert ref["sha256"] == digest(out / (k + ".wav"))
        kw.update(ref_audio=str(out / (k + ".wav")), ref_text=ref["text"])
        fn = model.generate_voice_clone
    else:
        kw.update(speaker=[voices[i] for i in ids], instruct=instr)
        fn = model.generate_custom_voice
    print("synth", keys)
    t = start()
    waves, sr = fn(**kw)
    elapsed = round(sync() - t, 3)
    assert len(waves) == len(ids)
    for j, (k, w) in enumerate(zip(keys, waves)):
        assert np.isfinite(w).all() and np.max(np.abs(w)) > 0.001
        p = out / (k + ".wav")
        sf.write(p, w, sr, subtype="PCM_16")
        row = dict(
            **info,
            **memory(),
            text=inputs[j],
            speaker=voices[ids[j]],
            direction=instr[j],
            seed=seed,
            lang=lang,
            batch=keys,
            elapsed_s=elapsed,
            duration_s=round(len(w) / sr, 3),
            sr=sr,
            sha256=digest(p),
            clipped=int((np.abs(w) >= 1).sum()),
            reference=ref and ref["sha256"],
        )
        save(k, row)
        print(k, elapsed, row["duration_s"], memory())


if args.job == "asr":
    recognize()
else:
    cases = (
        args.cases
        or dict(small=["chat"], large=["chat", "drama", "hush", "story"], base=["reuse"])[args.job]
    )
    for case in cases:
        for ids in (
            [[0], [1], [2]] if args.solo or case == "chat" or args.job == "base" else [[0, 1, 2]]
        ):
            speak(case, ids)
