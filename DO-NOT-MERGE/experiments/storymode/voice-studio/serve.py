"""Loopback experiment. No remote assets or public evidence endpoints."""

from discovery import *
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
import sys, webbrowser, unicodedata

port = 17842
host = f"127.0.0.1:{port}"
origin = "http://" + host
pool = ThreadPoolExecutor(1)
jobs = {}
lock = threading.Lock()


def single(text, lang):
    if not isinstance(text, str):
        return False
    t = unicodedata.normalize("NFKC", text.strip())
    if lang == "英文":
        return (2 <= len(t) <= 80 and bool(re.fullmatch(r"""[A-Za-z0-9 ,.!?'’:"-]+""", t))
                and bool(re.search("[A-Za-z]", t)))
    if not 2 <= len(t) <= 80 or re.search(
        r"[^\u4e00-\u9fffぁ-ゖァ-ヺー々0-9、。「」『』…,.!? \-~:]", t
    ):
        return False
    if lang == "中文":
        return not re.search("[ぁ-ヺー]", t) and bool(re.search("[一-鿿]", t))
    return (
        lang == "日文"
        and not re.search("[还着这吗呢们说让给从没为请听谢见欢]", t)
        and all(re.search("[ぁ-ヺ]", part) for part in re.split("[。.?!]+", t) if part.strip())
        and bool(re.search("[ぁ-ヺ]", t))
    )


def synth(j):
    with (DB / (j + ".log")).open("wb") as log:
        p = subprocess.run(
            [sys.executable, "synth.py", j],
            cwd=ROOT,
            stdout=log,
            stderr=subprocess.STDOUT,
            timeout=480,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if p.returncode:
            raise RuntimeError("synthesis failed")


def valid(j):
    dest = AUDIO / (j + ".wav")
    if not (DB / (j + ".done")).exists() or not dest.exists():
        return False
    receipt = read(DB / (j + ".done"))
    return receipt["sha256"] == hashlib.sha256(dest.read_bytes()).hexdigest() and receipt[
        "used"
    ] == [r["digest"] for r in read(DB / (j + ".task"))["refs"]]


def generate(clip, text):
    group = next(
        (
            g
            for file in DB.glob("*.json")
            for g in read(file)["groups"]
            if any(c["id"] == clip for c in g["clips"])
        ),
        None,
    )
    if not group:
        raise ValueError("片段已失效，请重新检索。")
    if not single(text, group["language"]):
        raise ValueError("请用本组对应的单一语言，输入 2～80 个字的台词。")
    refs = [dict(id=c["id"], digest=c["digest"]) for c in group["clips"]]
    task = dict(group=group["id"], refs=refs, text=text.strip(), lang=group["language"])
    j = key("base-0.6-v1", task)
    with lock:
        if j in jobs and not jobs[j].done():
            return j
        if valid(j):
            return j
        if sum(not f.done() for f in jobs.values()) >= 3:
            raise ValueError("试音排队中，请稍后重试。")
        save(DB / (j + ".task"), task)
        jobs[j] = pool.submit(synth, j)
    return j


def progress(j):
    if valid(j):
        return dict(status="ready", url=f"/audio/{j}.wav", count=read(DB / (j + ".done"))["count"])
    if j in jobs and not jobs[j].done():
        return dict(status="pending")
    return dict(status="error", error="试音生成失败，请重试。")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send(self, status, data, kind="application/json", extra=None):
        if isinstance(data, dict):
            data = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'none'; connect-src 'self'; media-src 'self' blob:; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
        )
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Length", str(len(data)))
        for k, v in (extra or {}).items():
            self.send_header(k, str(v))
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def allowed(self):
        return self.headers.get("Host") == host and self.headers.get("Origin", origin) == origin

    def do_GET(self):
        if not self.allowed():
            return self.send(403, {})
        if self.path == "/":
            return self.send(200, (ROOT / "index.html").read_bytes(), "text/html; charset=utf-8")
        m = re.fullmatch("/api/jobs/([a-f0-9]{32})", self.path)
        if m:
            return self.send(200, progress(m[1]))
        m = re.fullmatch(r"/audio/([a-f0-9]{32}\.wav)", self.path)
        if not m or not (AUDIO / m[1]).is_file():
            return self.send(404, {})
        buf = (AUDIO / m[1]).read_bytes()
        headers = {"Accept-Ranges": "bytes"}
        r = re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
        if r:
            a = int(r[1])
            b = min(len(buf) - 1, int(r[2]) if r[2] else len(buf) - 1)
            if a > b:
                return self.send(416, {}, extra={"Content-Range": f"bytes */{len(buf)}"})
            headers["Content-Range"] = f"bytes {a}-{b}/{len(buf)}"
            return self.send(206, buf[a : b + 1], "audio/wav", headers)
        return self.send(200, buf, "audio/wav", headers)

    def do_POST(self):
        if not self.allowed() or self.headers.get_content_type() != "application/json":
            return self.send(403, {})
        try:
            n = int(self.headers.get("Content-Length", 0))
            if not 0 < n <= 4096:
                raise ValueError()
            body = json.loads(self.rfile.read(n))
            if not isinstance(body, dict):
                raise ValueError()
            if self.path == "/api/search":
                return self.send(200, public(discover(body.get("name"), body.get("work"))))
            if self.path == "/api/generate":
                return self.send(200, dict(job=generate(body.get("clip"), body.get("text"))))
            return self.send(404, {})
        except (ValueError, LookupError) as e:
            msg = str(e)
            return self.send(
                422,
                dict(
                    error=msg
                    if msg.startswith(("请", "未找到", "试音", "片段"))
                    else "请检查输入后重试。"
                ),
            )
        except Exception as e:
            print(type(e).__name__, flush=True)
            return self.send(503, dict(error="联网检索暂时不可用，请稍后重试。"))


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(origin, flush=True)
    if "--open" in sys.argv:
        webbrowser.open(origin)
    server.serve_forever()
