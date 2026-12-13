"""One local voice for one group, with an auditable list of every reference."""

from discovery import *
from dataclasses import replace
import sys


def run(job):
    assert re.fullmatch("[0-9a-f]{32}", job)
    task = read(DB / (job + ".task"))
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", TOKENIZERS_PARALLELISM="false")
    import torch
    from qwen_tts import Qwen3TTSModel

    torch.set_num_threads(4)
    root = Path(os.environ.get("T2_VOICE_CACHE", Path.home() / ".cache" / "t2-voice"))
    start = time.monotonic()
    gpu = torch.cuda.is_available() and torch.cuda.mem_get_info()[0] > 3200 * 1024**2
    model = Qwen3TTSModel.from_pretrained(
        str(root / "Qwen3-TTS-12Hz-0.6B-Base"),
        device_map="cuda:0" if gpu else "cpu",
        dtype=torch.bfloat16 if gpu else torch.float32,
        attn_implementation="sdpa",
        local_files_only=True,
    )
    data = []
    for c in task["refs"]:
        p = AUDIO / (c["id"] + ".wav")
        if hashlib.sha256(p.read_bytes()).hexdigest() != c["digest"]:
            raise ValueError("changed reference")
        w, sr = sf.read(p, dtype="float32")
        assert sr == 24000 and w.ndim == 1
        data.append((w, sr))
    with torch.inference_mode():
        refs = model.create_voice_clone_prompt(ref_audio=data, x_vector_only_mode=True)
        assert len(refs) == len(task["refs"]) >= 2
        # Each normalized speaker vector participates equally. No translated captions as transcripts.
        vectors = torch.stack([item.ref_spk_embedding.float() for item in refs])
        norms = torch.linalg.vector_norm(vectors, dim=-1)
        assert torch.all(norms > 0)
        mean = torch.nn.functional.normalize(vectors, dim=-1).mean(dim=0)
        embedding = torch.nn.functional.normalize(mean, dim=-1) * norms.mean()
        prompt = replace(refs[0], ref_spk_embedding=embedding.to(refs[0].ref_spk_embedding.dtype))
        torch.manual_seed(812)
        wavs, sr = model.generate_voice_clone(
            text=task["text"],
            language={"中文": "Chinese", "日文": "Japanese", "英文": "English"}[task["lang"]],
            voice_clone_prompt=[prompt],
            non_streaming_mode=True,
            max_new_tokens=420,
        )
    w = wavs[0]
    assert (
        sr == 24000 and 0.3 < len(w) / sr < 33 and np.isfinite(w).all() and np.abs(w).max() > 0.005
    )
    tmp = AUDIO / (job + ".tmp")
    sf.write(tmp, w, sr, format="WAV", subtype="PCM_16")
    save(
        DB / (job + ".done"),
        dict(
            count=len(refs),
            used=[c["digest"] for c in task["refs"]],
            language=task["lang"],
            duration=len(w) / sr,
            seconds=round(time.monotonic() - start, 2),
            gpu=gpu,
            sha256=hashlib.sha256(tmp.read_bytes()).hexdigest(),
        ),
    )
    tmp.replace(AUDIO / (job + ".wav"))


if __name__ == "__main__":
    run(sys.argv[1])
