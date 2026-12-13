"""Build an offline listening page from verified local samples."""

from pathlib import Path
import hashlib, json
from html import escape as h
from lines import roles
import numpy as np
import soundfile as sf

base = Path(__file__).resolve().parent
results = base / "results"
groups = [
    ("chat", "日常 · 十二秒", "两轮用同一句话。先横向比较三个人，再纵向比较两轮的数字和否定词。"),
    ("reuse", "复用 · 换一句话", "用日常第一轮的短句作参考。听听对应的两句话像不像同一个人。"),
    ("drama", "情绪 · 签字", "注意停顿前后的情绪变化。"),
    ("hush", "耳语 · 那一页", "感受气声和距离，留意有无糊字。"),
    ("story", "独白 · 交接之夜", "同一晚，三个人各有一件不肯说出口的事。"),
]
html = [
    """<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>T² · 交接之夜｜试音</title>
<style>
body{background:#102529;color:#f4f0e6;font:16px/1.7 system-ui,"Microsoft YaHei",sans-serif;margin:0 auto;width:min(1080px,91%);padding:48px 0 96px}
h1{font:600 clamp(34px,6vw,60px)/1.25 serif;letter-spacing:.06em;margin:18px 0 8px}
h2{margin:0;font-size:21px}header{border-bottom:1px solid #476467;padding-bottom:22px}
small,summary,a{color:#f7c883;letter-spacing:.04em}p{margin:6px 0 16px;color:#bed1d2}
section{margin-top:38px}.row{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:12px;margin:10px 0}
article{background:#1b363a;border:1px solid #345156;border-radius:12px;padding:18px;min-width:0}
audio{width:100%;height:40px;margin:8px 0}summary{cursor:pointer;font-size:14px}details{font-size:14px}a{display:inline-block;margin-right:14px}
</style><header><small>T²　/　声线实验　·　01</small><h1>交接之夜</h1>
<p>先听 A、B、C，再展开看角色、模型与识别结果。同一个字母始终对应同一个参考声线。台词仅供测试。</p>
"""
]
parts = []
n = 0
for case, title, tip in groups:
    rows = []
    for job in ("small", "large", "base"):
        row = []
        for i in range(3):
            k = f"{job}-{case}-{i}"
            p = results / (k + ".wav")
            if not p.is_file():
                continue

            def read(s):
                return json.loads((results / (k + s + ".json")).read_text(encoding="utf-8"))

            data = read("")
            assert hashlib.sha256(p.read_bytes()).hexdigest() == data["sha256"]
            if (results / (k + ".asr.json")).is_file():
                asr = read(".asr")
                assert asr["sha256"] == data["sha256"]
                note = f"回听转写　{h(asr['text'])}"
            else:
                note = "待转写"
            if (results / (k + ".segments.json")).is_file():
                segments = read(".segments")
                assert segments["sha256"] == data["sha256"]
                note += "<br>分段转写　" + h(" / ".join(segments["words"]))
            if case == "chat" and job == "small":
                w, sr = sf.read(p)
                if parts:
                    parts.append(np.zeros(sr // 2))
                parts.append(w)
            n += 1
            row.append(f"""<article><small>声线　{"ABC"[i]}　 /　 {data["duration_s"]:.1f} 秒</small>
            <audio preload="none" controls src="results/{k}.wav"></audio>
            <div>{h(data["text"])}</div>
            <details><summary>揭晓声线与转写</summary>{roles[i]} · {data["speaker"]}<br>{data["model"]}<br>{h(data["direction"])}<br>{note}</details></article>""")
        label = (
            ("<small>第" + ("一" if job == "small" else "二") + "轮</small>")
            if case == "chat"
            else ""
        )
        if row:
            rows.append(label + '<div class="row">' + "".join(row) + "</div>")
    if rows:
        html[0] += f'<a href="#{case}">{title.split(" ·")[0]}</a>'
        html.append(
            f'<section id="{case}"><h2>{title}</h2><p>{tip}</p>' + "".join(rows) + "</section>"
        )
if parts:
    sf.write(base / "preview.wav", np.concatenate(parts), sr, subtype="PCM_16")
html[0] += "</header>"
html.append(
    """<script>document.addEventListener('play',e=>{for(const a of document.querySelectorAll('audio')) if(a!==e.target)a.pause()},true)</script></html>"""
)
(base / "listen.html").write_text("\n".join(html), encoding="utf-8")
print(n, "audio files verified")
