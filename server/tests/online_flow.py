"""对两个实际 Rust 进程和隔离 PostgreSQL 执行验证。平台端用合成收据。"""
from datetime import date, timedelta
from base64 import urlsafe_b64encode
import json
import os
from pathlib import Path
import socket
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from uuid import UUID, uuid4, uuid5

import psycopg

from shared_profile_writes import verify as verify_shared_profile_writes
from shared_seed_pages import verify as verify_shared_seed_pages


DSN = os.environ["T2_GAME_TEST_DATABASE_URL"]
assert DSN.rsplit("/", 1)[1] == "t2_online_queue_test"
BINARY = Path(os.environ["T2_GAME_TEST_BINARY"])
KEY = "synthetic-host-test-key-0123456789abcdef_123456"
NOTICE = "synthetic-notice-test-key-0123456789abcdef_123456"
PURGE_KEY = "synthetic-account-purge-key-0123456789abcdef"
PREVIOUS_NOTICE = "synthetic-previous-notice-key-0123456789abcdef"
PERMISSIONS = ["roles.manage", "roles.view", "chat.view", "chat.send", "models.personal", "tasks.view", "capabilities.view", "capabilities.manage", "relationship.debug.manage"]
CONTACT_STARTED = threading.Event()
CONTACT_RELEASE = threading.Event()
RECEIPTS = {}
RECEIPT_READS = []
REQUESTS = []
VERIFIED_ATTACHMENTS = set()
MISSING_RECEIPTS = {}
RATE_LIMITED_REQUESTS = {}
CHAT_STARTED = threading.Event()
CHAT_RELEASE = threading.Event()
VECTOR_STARTED = threading.Event()
VECTOR_RELEASE = threading.Event()
STOP_MODEL_STARTED = threading.Event()
STOP_MODEL_RELEASE = threading.Event()
IDENTITY_REQUESTS = []
AVATAR_REQUESTS = {}
CROP_WRITES = []
ROLE_PURGES = []
CANCELLED_AVATARS = {}
AVATAR_REFERENCES = {}
CACHED_TOKEN = "synthetic." + urlsafe_b64encode(json.dumps({"exp": int(time.time()) + 90}).encode()).decode().rstrip("=") + ".signature"


def envelope(data):
    return {"code": 200, "msg": "合成", "data": data}


PLAYER_CLOCKS = {}


def player_clock(account):
    return PLAYER_CLOCKS.get(account, {"timezone": "Asia/Taipei", "revision": 1})


class Platform(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def respond(self, status, value):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass  # The shutdown case deliberately closes this upstream request after dispatch.

    def do_GET(self):
        assert self.headers["X-T2-Game-Service"] == KEY
        if "/avatars/" in self.path:
            parsed = urlsplit(self.path)
            if parse_qs(parsed.query).get("variant"):
                return self.respond(200, envelope({"url": "https://example.com/private-avatar"}))
            status = AVATAR_REQUESTS.get(parsed.path)
            return self.respond(200 if status else 404, envelope(status))
        if "/attachments/" in self.path:
            return self.respond(200 if self.path in VERIFIED_ATTACHMENTS else 404, envelope({"ready": True}))
        if self.path.endswith("/session"):
            account = (self.headers.get("Authorization") or "").removeprefix("Bearer ")
            IDENTITY_REQUESTS.append(account)
            if account == CACHED_TOKEN:
                account = "owner-a"
            account, _, device = account.partition("|")
            return self.respond(200 if account else 401, envelope({
                "account_id": account, "session_id": device or account, "permissions": PERMISSIONS,
                "player_clock": player_clock(account),
            }))
        if urlsplit(self.path).path.endswith("/contact-clock"):
            return self.respond(200, envelope(player_clock(parse_qs(urlsplit(self.path).query)["account_id"][0])))
        params = parse_qs(urlsplit(self.path).query)
        key = (urlsplit(self.path).path, *(params.get(field, [""])[0] for field in ("account_id", "purpose", "request_id")))
        if key[2]:
            RECEIPT_READS.append(key)
        if key in RECEIPTS:
            return self.respond(200, envelope(RECEIPTS[key]))
        self.respond(404, {"code": 404, "data": {"error_code": "COMMON-9001"}})

    def do_PUT(self):
        assert self.headers["X-T2-Game-Service"] == KEY
        raw = self.rfile.read(int(self.headers["Content-Length"]))
        if self.path.endswith("/permanent-deletion"):
            assert self.headers["Authorization"] is None
            ROLE_PURGES.append(json.loads(raw))
            return self.respond(503 if len(ROLE_PURGES) == 1 else 200, envelope({"deleted": True}))
        assert self.headers["Authorization"]
        if "/avatar-crops/" in self.path:
            data = json.loads(raw)
            CROP_WRITES.append(data)
            if data["portrait"] == "fail":
                return self.respond(503, envelope(None))
            return self.respond(200, envelope({"asset_id": urlsplit(self.path).path.rsplit("/", 1)[1]}))
        if "/attachments/" in self.path:
            VERIFIED_ATTACHMENTS.add(self.path)
            return self.respond(200, envelope({"ready":True}))
        self.respond(200, envelope({"ok": True}))

    def do_DELETE(self):
        assert self.headers["X-T2-Game-Service"] == KEY and self.headers["Authorization"]
        if "/avatars/" in self.path:
            AVATAR_REQUESTS[urlsplit(self.path).path] = {"status": "failed", "cancelled": True, "may_have_been_billed": False}
            return self.respond(200, envelope({"status": "failed", "cancelled": True, "may_have_been_billed": False}))
        VERIFIED_ATTACHMENTS.discard(self.path)
        self.respond(200, envelope({"removed": True}))

    def do_POST(self):
        assert self.headers["X-T2-Game-Service"] == KEY
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path.endswith("/player-timezones"):
            return self.respond(200, envelope({
                account: player_clock(account) for account in data["account_ids"]
            }))
        if self.path.endswith("/avatar-receipts"):
            assert self.headers["Authorization"] and len(data) <= 100
            return self.respond(200, envelope([
                {**key, "dispatch": "not_sent", "fee": "0", "cancelled_at_ms": finished}
                for key in data
                if (finished := CANCELLED_AVATARS.get((key["role"], key["id"]))) is not None
            ]))
        if "/attachments/" in self.path:
            assert data["media_type"] == "image/png"
            return self.respond(200, envelope({"ready":False,"upload_url":"https://example.com/test","headers":{}}))
        if "/avatars/" in self.path:
            assert self.headers["Authorization"] and isinstance(data["prompt"], str)
            path = urlsplit(self.path).path
            AVATAR_REFERENCES[path] = data["references"]
            AVATAR_REQUESTS.setdefault(path, {"status": "succeeded", "asset_id": path.rsplit("/", 1)[1]})
            return self.respond(200, envelope({"status": "started", "phase": "queued"}))
        if self.path.endswith("/notify"):
            return self.respond(200, envelope({"status":"cancelled", "targets":0}))
        ident, purpose = data["request_id"], data["purpose"]
        key = (self.path, data["account_id"], purpose, ident)
        if key in RECEIPTS:
            return self.respond(200, envelope(RECEIPTS[key]))
        REQUESTS.append((purpose, data["payload"]))
        latest = data["payload"].get("messages", [{}])[-1].get("content")
        if purpose == "chat" and latest == "测试原回合限流" and RATE_LIMITED_REQUESTS.setdefault(key[:3], ident) == ident:
            receipt = {"request_id": ident, "status": "failed", "failure_reason": "rate_limited"}
            RECEIPTS[key] = receipt
            return self.respond(200, envelope(receipt))
        if purpose == "chat" and latest in ("测试权威未知", "测试核对发现权威未知"):
            receipt = {"request_id": ident, "status": "uncertain"}
            RECEIPTS[key] = receipt
            if latest == "测试核对发现权威未知":
                return self.respond(502, envelope(None))
            return self.respond(200, envelope(receipt))
        if purpose == "chat" and latest == "测试收据彻底缺失" and MISSING_RECEIPTS.setdefault(key[:3], ident) == ident:
            return self.respond(502, envelope(None))
        if purpose == "chat" and latest == "等待事实变更用的消息":
            CHAT_STARTED.set()
            assert CHAT_RELEASE.wait(15)
        if purpose == "vision" and latest[0]["text"] == "请重看这张旧照片":
            CHAT_STARTED.set()
            assert CHAT_RELEASE.wait(15)
        if purpose == "chat" and latest == "验证停机保留原次收据":
            STOP_MODEL_STARTED.set()
            assert STOP_MODEL_RELEASE.wait(25)
        if purpose in ("recall_chat", "recall_background"):
            inputs = data["payload"]["input"]
            if inputs[0] == "向量不可用时只保留用户纠正":
                receipt = {"request_id": ident, "status": "failed", "failure_reason": "budget_paused"}
                RECEIPTS[key] = receipt
                return self.respond(200, envelope(receipt))
            if inputs[0].startswith("等待读取旧版记忆"):
                VECTOR_STARTED.set()
                assert VECTOR_RELEASE.wait(7)
            vectors = [[1.0, 0.0] for _ in inputs]
            receipt = {"request_id": ident, "status": "succeeded",
                       "result": {"model": "test-embedding", "vectors": vectors}}
            RECEIPTS[key] = receipt
            return self.respond(200, envelope(receipt))
        content = {
            "chat": {"messages": [{"type": "text", "content": "第一条回信"}, {"type": "action", "content": "笑了笑"}]},
            "vision": {"messages": [{"type":"text", "content":"看到了"}], "image_description":"图里有蓝色的纸船"},
            "calendar": {},
            "schedule": {"blocks": [{"start": "00:00", "end": "24:00", "activity": "整理植物",
                                     "activity_type": "personal", "interruptibility": "free"}]},
            "life": {"experience": "给窗台上的绿植换了盆"},
            "memory": {"summary": "合成有效记忆"},
            "diary": {"diary": "记录当天真实活动"},
            "contact": {"contact": "你到家了吗？"},
        }[purpose]
        if purpose in ("schedule", "calendar", "life"):
            incoming = json.loads(data["payload"]["messages"][-1]["content"])
            if purpose == "calendar" or (purpose == "schedule" and "month" in incoming["task"]):
                start = incoming["plan"]["window_start"]
                content = {"entries": [{"entry_key":"bookshop", "entry_kind":"calendar_event",
                         "title":"去书店挑画册", "start_date":start, "end_date":start,
                         "activity_type":"appointment", "constraint_level":"soft", "status":"tentative"}]}
            if purpose == "life" and incoming["role"].get("identity") == "种植爱好者":
                conversation = json.dumps(incoming["recent_conversation"], ensure_ascii=False)
                assert "下午改去书店" in conversation and "笑了笑" not in conversation
                assert incoming["interest_project"] == {"goal":"养花","previous_stage":None}
                content = {"experience": "根据玩家今天的改约去了书店", "interest_progress":{
                    "result":"在书店选到养花笔记","review":"先整理现有植株的记录",
                    "completed":False,"next_step":"给植株补光",
                }}
            if purpose == "life" and incoming["role"].get("identity") == "兴趣接续验收":
                stage = incoming["interest_project"]["previous_stage"]
                assert stage["number"] == 1 and stage["next_step"] == "挂起画纸"
                assert incoming["day_experiences"][0]["experience"] == "今天已画好一张草图"
                content = {"experience":"把草图挂起来晾干", "interest_progress":{
                    "result":"挂好画纸","review":"画面已稳定","completed":True,
                }}
        if purpose == "contact":
            CONTACT_STARTED.set()
            assert CONTACT_RELEASE.wait(20)
        if purpose == "diary":
            assert data["payload"]["max_tokens"] == 4096
            incoming = json.loads(data["payload"]["messages"][-1]["content"])
            if incoming["role"].get("identity") == "日记验收来源":
                mode = "复核" if incoming["task"]["draft"] else "草稿"
                content = {"diary": f"{mode}，{incoming['facts'][-1]}"}
        receipt = {"request_id": ident, "status": "succeeded",
                   "result": {"choices": [{"message": {"content": json.dumps(content, ensure_ascii=False)}}],
                              "usage": {"prompt_tokens": 43, "completion_tokens": 13}}}
        RECEIPTS[key] = receipt
        if purpose == "chat" and latest == "测试收据已入账但响应丢失":
            return self.respond(502, envelope(None))
        self.respond(200, envelope(receipt))


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait(check, description, seconds=40):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(.2)
    raise AssertionError(description)


def measure(name, action, *args, **kwargs):
    """Time a named player action after setup, without logging request data."""
    if not os.environ.get("T2_MEASURE_JOURNEY"):
        return action(*args, **kwargs)
    start = time.perf_counter_ns()
    result = action(*args, **kwargs)
    elapsed_ms = (time.perf_counter_ns() - start) / 1_000_000
    print("T2_TIME " + json.dumps({"step": name, "ms": elapsed_ms}), flush=True)
    return result


def main():
    test_platform = ThreadingHTTPServer(("127.0.0.1", 0), Platform)
    threading.Thread(target=test_platform.serve_forever, daemon=True).start()
    immediate, background, internal = port(), port(), port()
    config = {**os.environ, "T2_GAME_DATABASE_URL": DSN, "T2_GAME_AUTHORITY_KEY": KEY,
              "T2_GAME_ACCOUNT_PURGE_KEY": PURGE_KEY, "T2_GAME_NOTICE_KEY": NOTICE, "T2_GAME_NOTICE_PREVIOUS_KEY": PREVIOUS_NOTICE,
              "T2_GAME_INTERNAL_LISTEN": f"127.0.0.1:{internal}",
              "T2_GAME_PLATFORM_ORIGIN": f"http://127.0.0.1:{test_platform.server_port}"}
    subprocess.run([BINARY, "initialize"], env=config, check=True)
    processes = []

    def start(mode, number):
        child = subprocess.Popen([BINARY, mode], env={**config, "T2_GAME_LISTEN": f"127.0.0.1:{number}"})
        processes.append(child)
        return child

    def call(path, body=None, *, method=None, owner="owner-a", expected=200, number=None, timeout=4,
             with_envelope=False):
        if method == "PUT" and isinstance(body, dict):
            if path.endswith("/contact") and "expected_profile_revision" not in body:
                current = call(path, owner=owner, number=number)
                body = {**body, "expected_profile_revision": current["profile_revision"]}
            if path.endswith("/context") and "expected_revision" not in body:
                current = call(path, owner=owner, number=number)
                body = {**body, "lineage_id": current["lineage_id"], "expected_revision": current["revision"]}
        req = Request(
            f"http://127.0.0.1:{number or immediate}/api/game/v1/{path}",
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Authorization": f"Bearer {owner}", "Content-Type": "application/json"},
            method=method,
        )
        try:
            with urlopen(req, timeout=timeout) as response:
                status, payload = response.status, response.read()
        except HTTPError as error:
            status, payload = error.code, error.read()
        if isinstance(expected, tuple):
            assert status in expected, (path, status, expected, payload)
        else:
            assert status == expected, (path, status, expected, payload)
        if with_envelope:
            return status, json.loads(payload)
        if isinstance(expected, tuple):
            return status
        return json.loads(payload)["data"] if status < 400 and payload else True

    def ready(number):
        try:
            with urlopen(f"http://127.0.0.1:{number}/api/game/v1/ready", timeout=2) as response:
                return response.status == 200
        except OSError:
            return False

    try:
        chat_service = start("immediate", immediate)
        work = start("background", background)
        wait(lambda: ready(immediate) and ready(background), "即时和后台就绪")
        rich_owner = "rich-media-host"
        rich_role = str(uuid4())
        rich_path = f"roles/{rich_role}"
        call("roles", {"role_id":rich_role,"name":"富消息验收","native_shared":True,
                       "profile":{"interaction_mode":"scene"}}, owner=rich_owner, expected=201)
        target = call(rich_path + "/messages", {"request_id": str(uuid4()), "text":"第一回合",
                      "device_model":True}, owner=rich_owner, expected=202)
        scene = {"request_id":str(uuid4()),"device_model":True,
                 "parts":[{"type":"action","text":"把相册放下"},{"type":"text","text":"看看相册"}],
                 "reply_to":{"cursor":target["cursor"],"part":0},"reply_on_part":1}
        scene_ack = call(rich_path+"/messages",scene,owner=rich_owner,expected=202)
        assert call(rich_path+"/messages",scene,owner=rich_owner,expected=202) == scene_ack
        call(rich_path+"/messages",{**scene,"reply_to":{"cursor":target["cursor"],"part":1}},owner=rich_owner,expected=409)
        call(rich_path+"/messages",{**scene,"request_id":str(uuid4()),
             "reply_to":{"cursor":target["cursor"],"part":1}},owner=rich_owner,expected=400)
        page = call(f"{rich_path}/messages?from={scene_ack['cursor']}",owner=rich_owner)["messages"]
        assert page[0]["reply_on_part"] == 1 and page[0]["reply_to"]["cursor"] == target["cursor"]
        assert [part["type"] for part in page[0]["segments"]] == ["action","text"]
        assets = [str(uuid4()) for _ in range(9)]
        for asset in assets:
            call(f"{rich_path}/attachments/{asset}",{},method="PUT",owner=rich_owner)
        photo = {"request_id":str(uuid4()),"device_model":True,
                 "parts":[{"type":"photo","attachment_ids":assets,"caption":""}]}
        photo_ack = call(rich_path+"/messages",photo,owner=rich_owner,expected=202)
        assert call(rich_path+"/messages",photo,owner=rich_owner,expected=202) == photo_ack
        call(rich_path+"/messages",{**photo,"request_id":str(uuid4())},owner=rich_owner,expected=409)
        preferences = call(rich_path+"/contact",owner=rich_owner)
        relation = call(rich_path+"/relationship-policy/intimacy",{
            "expected_lineage_id":rich_role,"expected_boundary_version":1,
            "expected_profile_revision":preferences["profile_revision"]},
            method="PUT",owner=rich_owner)
        assert relation["allow_intimate_relationship"] and relation["boundary_version"] == 2
        call(rich_path+"/relationship-policy/intimacy",{
            "expected_lineage_id":rich_role,"expected_boundary_version":1,
            "expected_profile_revision":preferences["profile_revision"]},
            method="PUT",owner=rich_owner,expected=409)
        sharing = call(rich_path+"/sharing",owner=rich_owner)
        assert not call(rich_path+"/sharing",{"lineage_id":rich_role,"enabled":False,
             "expected_revision":sharing["revision"]},method="PUT",owner=rich_owner)["enabled"]
        assert call(rich_path+"/interest",owner=rich_owner)["projects"] == []
        def purge(key, expected):
            req = Request(f"http://127.0.0.1:{internal}/internal/game/v1/accounts/{rich_owner}/purge",
                          method="PUT",headers={"X-T2-Game-Service":key})
            try:
                with urlopen(req,timeout=4) as response:
                    assert expected == response.status
                    assert json.loads(response.read())["data"] == {"account_id":rich_owner,
                        "purged":True,"database_cleared":True,"cache_cleared":True}
            except HTTPError as error:
                assert error.code == expected
        purge(NOTICE, 401)
        purge(PURGE_KEY, 200)
        purge(PURGE_KEY, 200)
        assert call("account/snapshot",owner=rich_owner) == {"position":0,"roles":[],"deleted_roles":[]}
        clock_owner = "timezone-isolated"
        clock_mac, clock_phone = clock_owner + "|mac", clock_owner + "|phone"
        clock_role = str(uuid4())
        clock_path = f"roles/{clock_role}"
        west, east = "Etc/GMT+12", "Pacific/Kiritimati"
        PLAYER_CLOCKS[clock_owner] = {"timezone": east, "revision": 1}
        draft = {"role_id": clock_role, "name": "共享时区验收", "native_shared": True, "profile": {}}
        measure("createRole", call, "roles", draft, owner=clock_mac, expected=201)

        def snapshot(device):
            return call("account/snapshot", owner=device)["roles"][0]

        def verify_clock(device, mode, timezone, revision):
            role = snapshot(device)
            assert (role["role_timezone"], role["timezone"], role["profile_revision"]) == (mode, timezone, revision), role
            plan = (measure("openDayPlan", call, f"{clock_path}/plans", owner=device) if revision == 1
                    else call(f"{clock_path}/plans", owner=device))
            with psycopg.connect(DSN) as db:
                expected_day = db.execute("SELECT (now() AT TIME ZONE %s)::date", (timezone,)).fetchone()[0]
            assert plan["timezone"] == timezone and plan["today"] == expected_day.isoformat(), plan
            assert plan["revision"] == role["timeline_version"], (plan, role)
            return expected_day

        def save_clock(device, revision, mode, expected=200):
            return call(f"{clock_path}/profile", {
                "profile_revision": revision, "name": draft["name"], "profile": {}, "timezone": mode,
            }, method="PUT", owner=device, expected=expected)

        def change_player_clock(timezone):
            PLAYER_CLOCKS[clock_owner] = {"timezone": timezone, "revision": player_clock(clock_owner)["revision"] + 1}
            snapshot(clock_phone)
            with psycopg.connect(DSN) as db:
                assert db.execute("SELECT player_timezone FROM game_role WHERE role_id=%s", (clock_role,)).fetchone() == (timezone,)

        first_day = verify_clock(clock_phone, None, east, 1)
        # An explicit zone remains fixed even when it originally equals the account zone.
        measure("setFixedTimezone", save_clock, clock_mac, 1, {"mode":"fixed", "timezone": east})
        assert verify_clock(clock_phone, east, east, 2) == first_day
        change_player_clock(west)
        assert verify_clock(clock_phone, east, east, 2) == first_day
        measure("followPlayerTimezone", save_clock, clock_phone, 2, {"mode":"follow"})
        assert verify_clock(clock_mac, None, west, 3) != first_day
        before = call("account/snapshot", owner=clock_mac)["position"]
        change_player_clock(east)
        assert verify_clock(clock_phone, None, east, 3) == first_day
        sync = call(f"account/changes?after={before}", owner=clock_mac)["changes"]
        assert len(sync) == 1 and sync[0]["role"]["timezone"] == east, sync
        call("roles", draft, owner=clock_phone, expected=201)
        save_clock(clock_phone, 3, {"mode":"fixed", "timezone": "Wrong/Zone"}, expected=400)
        verify_clock(clock_mac, None, east, 3)
        save_clock(clock_phone, 3, {"mode":"fixed", "timezone": west})
        verify_clock(clock_mac, west, west, 4)
        save_clock(clock_mac, 4, {"mode":"follow"})
        verify_clock(clock_phone, None, east, 5)
        save_clock(clock_phone, 4, {"mode":"fixed", "timezone": west}, expected=409)

        contact = {"contact_enabled": False, "contact_frequency": "low",
                   "quiet_hours_enabled": True, "quiet_start": "21:00", "quiet_end": "08:00"}
        call(f"{clock_path}/contact", contact, method="PUT", owner=clock_mac)
        saved_contact = measure("readContactOnSecondDevice", call, f"{clock_path}/contact", owner=clock_phone)
        assert all(saved_contact[key] == value for key, value in contact.items())
        assert saved_contact["relationship"] == {
            "allow_intimate_relationship": False, "lineage_id": clock_role, "boundary_version": 1,
        }
        assert snapshot(clock_phone)["profile_revision"] == 6
        call(f"{clock_path}/context", {"enhanced": True}, method="PUT", owner=clock_phone)
        recall_state = call(f"{clock_path}/context", owner=clock_mac)
        assert recall_state["enhanced"] and recall_state["last_outcome"] is None
        assert snapshot(clock_mac)["profile_revision"] == 7
        save_clock(clock_mac, 5, {"mode":"fixed", "timezone": west}, expected=409)
        assert snapshot(clock_phone)["profile"]["contact_frequency"] == "low"
        current_clock = player_clock(clock_owner)
        PLAYER_CLOCKS[clock_owner] = {"timezone": west, "revision": current_clock["revision"] - 1}
        assert verify_clock(clock_phone, None, east, 7) == first_day
        PLAYER_CLOCKS[clock_owner] = current_clock
        # The paused role is resolved by authorized reads. Enabling background refresh
        # proves the independent periodic path without creating a life job for this test.
        with psycopg.connect(DSN, autocommit=True) as db:
            db.execute("""UPDATE game_role SET background_enabled=true,next_life_at=now()+interval '30 days',
                          player_timezone_checked_at=NULL WHERE role_id=%s""", (clock_role,))
        PLAYER_CLOCKS[clock_owner] = {"timezone": east, "revision": current_clock["revision"] + 1}

        def refreshed_without_device():
            with psycopg.connect(DSN) as db:
                return db.execute("SELECT player_timezone_revision FROM game_role WHERE role_id=%s",
                                  (clock_role,)).fetchone()[0] == player_clock(clock_owner)["revision"]

        wait(refreshed_without_device, "活动跟随角色由独立后台检查时区")
        with psycopg.connect(DSN, autocommit=True) as db:
            db.execute("UPDATE game_role SET background_enabled=false WHERE role_id=%s", (clock_role,))

        call(f"{clock_path}/contact", owner="owner-b", expected=404)
        call(f"{clock_path}/context", owner="owner-b", expected=404)
        with psycopg.connect(DSN) as db:
            assert db.execute("SELECT count(*) FROM game_job WHERE account_id=%s", (clock_owner,)).fetchone() == (0,)
        print("共享账号时区、明确覆盖、跨日期日程和双会话读回通过，零模型任务", flush=True)
        # All contenders have actually read the same row revision. One write must
        # commit, and the full profile from the winner must be visible in every session.
        race_owner = "isolated-profile-race"
        race_role = str(uuid4())
        call("roles", {"role_id": race_role, "name": "初始角色", "native_shared": True, "profile": {}},
             owner=race_owner, expected=201)
        for count in (2, 3, 2, 4):
            clients = [f"{race_owner}|device-{i}" for i in range(count)]
            reads = [snapshot(device) for device in clients]
            revision = reads[0]["profile_revision"]
            assert all(row["role_id"] == race_role and row["profile_revision"] == revision for row in reads)
            barrier = threading.Barrier(count)
            def compete(i):
                name = f"选择 {revision}-{i}"
                barrier.wait(timeout=4)
                status = call(f"roles/{race_role}/profile", {
                    "profile_revision": revision, "name": name, "profile": {"background": name},
                    "timezone": {"mode": "follow"},
                }, method="PUT", owner=clients[i], expected=(200, 409))
                return name, status
            with ThreadPoolExecutor(max_workers=count) as pool:
                outcomes = dict(pool.map(compete, range(count)))
            assert sorted(outcomes.values()) == [200] + [409] * (count - 1), outcomes
            winner = next(name for name, status in outcomes.items() if status == 200)
            for device in clients:
                row = snapshot(device)
                assert (row["name"], row["profile"]["background"], row["profile_revision"]) == (winner, winner, revision + 1)
        verify_shared_profile_writes(call, DSN)
        verify_shared_seed_pages(call, DSN)
        seed_owner = "initial-memory"
        seed_mac, seed_phone = seed_owner + "|mac", seed_owner + "|phone"
        seed_role = str(uuid4())
        seed_path = f"roles/{seed_role}"
        seed_url = seed_path + "/timeline"
        seed_request = {
            "role_id": seed_role, "name": "初始记忆验收", "timezone": "Asia/Taipei",
            "native_shared": True, "profile": {"background": "合成资料"},
            "initial_memories": [
                {"source_id": "memory-b", "title": "纸盒", "content": "纸盒有绿蜡封", "tags": []},
                {"source_id": "memory-a", "title": "信纸", "content": "紫罗兰信纸\n收在书架", "tags": ["线索"]},
            ],
        }
        duplicated = {**seed_request, "initial_memories": [seed_request["initial_memories"][0]] * 2}
        call("roles", duplicated, owner=seed_mac, expected=400)
        call("roles", {**seed_request, "profile": {"initial_memory": "旧的重复副本"}}, owner=seed_mac, expected=400)
        assert call("account/snapshot", owner=seed_mac) == {"position": 0, "roles": [], "deleted_roles": []}
        with ThreadPoolExecutor(max_workers=2) as executor:
            initial_results = list(executor.map(
                lambda item: call("roles", item[0], owner=item[1], expected=201),
                [(seed_request, seed_mac), ({**seed_request, "initial_memories":
                    list(reversed(seed_request["initial_memories"]))}, seed_phone)],
            ))
        assert initial_results[0] == initial_results[1]
        snapshot = measure("openRosterOnSecondDevice", call, "account/snapshot", owner=seed_phone)
        assert len(snapshot["roles"]) == 1 and "initial_memory" not in snapshot["roles"][0]["profile"]
        initial_facts = measure("openInitialMemories", call, seed_url, owner=seed_mac)
        assert call(seed_url, owner=seed_phone) == initial_facts
        assert len(initial_facts["facts"]) == 2
        assert all(fact["kind"] == "seed" for fact in initial_facts["facts"])
        call(seed_url, owner="owner-b", expected=404)
        facts_by_title = {fact["body"]["title"]: fact for fact in initial_facts["facts"]}
        assert facts_by_title["信纸"]["body"]["content"] == "紫罗兰信纸\n收在书架"
        call("account/recall-mode", {"mode": "full_text"}, method="PUT", owner=seed_mac)

        def seed_prompt():
            turn = {"request_id": str(uuid4()), "text": "紫罗兰信纸和绿蜡封是什么", "device_model": True}
            submitted = call(seed_path + "/messages", turn, owner=seed_phone, expected=202)
            path = f"jobs/{submitted['job_id']}"
            operation = {"request_id": turn["request_id"]}
            prepared = call(path + "/device-input", operation, owner=seed_phone)
            messages = prepared["payload"]["messages"][:-1]
            call(path + "/device-result", {**operation, "state": "succeeded",
                 "parts": [{"type": "text", "text": "合成回执", "delay_seconds": 0}]}, method="PUT", owner=seed_phone)
            return json.dumps(messages, ensure_ascii=False)

        original_prompt = seed_prompt()
        assert "紫罗兰信纸" in original_prompt and "绿蜡封" in original_prompt
        seed_a = f"{seed_path}/facts/{facts_by_title['信纸']['fact_id']}"
        seed_b = f"{seed_path}/facts/{facts_by_title['纸盒']['fact_id']}"
        call(seed_a, {"revision": 1, "correction": "藏蓝信纸在抽屉"}, method="PUT", owner=seed_phone)
        call(seed_b, {"revision": 1, "correction": None}, method="PUT", owner=seed_mac)
        call(seed_a, {"revision": 1, "correction": "过期更正"}, method="PUT", owner=seed_mac, expected=409)
        assert call("roles", seed_request, owner=seed_phone, expected=201) == initial_results[0]
        assert call("account/changes?after=" + str(snapshot["position"]),
                    owner=seed_mac)["changes"][-1]["role"]["timeline_version"] > initial_facts["revision"]
        corrected = call(seed_url, owner=seed_mac)["facts"]
        assert len([fact for fact in corrected if fact["kind"] == "seed"]) == 1
        corrected = next(fact for fact in corrected if fact["kind"] == "seed")
        assert corrected["revision"] == 2
        assert corrected["body"] == {
            "title": "信纸", "tags": ["线索"], "player_confirmed_correction": "藏蓝信纸在抽屉",
            "confidence": 0.7, "seed_order": 0,
        }
        with psycopg.connect(DSN, autocommit=True) as db:
            assert db.execute(
                "SELECT kind,model_dispatched_at FROM game_job WHERE account_id=%s", (seed_owner,)
            ).fetchall() == [("chat", None)]
            assert db.execute(
                "SELECT count(*) FROM game_fact WHERE account_id=%s AND kind='seed' AND forgotten AND body='null'::jsonb",
                (seed_owner,),
            ).fetchone() == (1,)
        prepared = seed_prompt()
        assert "藏蓝信纸在抽屉" in prepared and "紫罗兰信纸" not in prepared and "绿蜡封" not in prepared
        print("初始记忆并发提交、多端同步、更正遗忘、重试不复活及零模型请求通过", flush=True)
        expected_export = [{"title":"信纸","content":"藏蓝信纸在抽屉","tags":["线索"],"confidence":0.7}]
        assert call(seed_path + "/card-seeds", owner=seed_mac)["initial_memories"] == expected_export
        assert call(seed_path + "/card-seeds", owner=seed_phone)["initial_memories"] == expected_export
        call(seed_path + "/card-seeds", owner="owner-b", expected=404)

        cognition = seed_path + "/cognition"
        with psycopg.connect(DSN, autocommit=True) as db:
            for key, summary, private in (
                ("editor","明定偏好 ZC401",False),("breaks","未经确认 ZC402",True),
            ):
                db.execute(
                    "INSERT INTO game_cognition_observation(account_id,role_id,fact_id,source_revision,item_id,section,item_key,summary,private)"
                    " VALUES(%s,%s,%s,2,%s,'user_model',%s,%s,%s)",
                    (seed_owner,seed_role,corrected["fact_id"],str(uuid4()),key,summary,private),
                )

        def change(owner, view, op, **fields):
            return call(cognition, {"expected_revision":view["revision"],"operation":op,**fields},method="PUT",owner=owner)

        view = call(cognition, owner=seed_mac)
        assert call(cognition, owner=seed_phone) == view
        assert view["private_hypotheses"][0]["summary"] == "未经确认 ZC402"
        assert "ZC401" in seed_prompt() and "ZC402" not in seed_prompt()
        corrected_view = change(seed_phone,view,"correct",section="user_model",key="editor",summary="新偏好 ZC403")
        assert call(cognition,owner=seed_mac) == corrected_view
        assert "ZC403" in seed_prompt() and "ZC401" not in seed_prompt()
        forgotten = change(seed_mac,corrected_view,"forget",section="user_model",key="editor")
        assert not forgotten["sections"]["user_model"] and call(cognition,owner=seed_phone) == forgotten
        forgotten_prompt = seed_prompt()
        assert "ZC403" not in forgotten_prompt and "ZC401" not in forgotten_prompt
        accepted = change(seed_phone,forgotten,"confirm_hypothesis",target_section="user_model",key="breaks",summary="本人确认 ZC404")
        assert not accepted["private_hypotheses"] and "ZC404" in seed_prompt()
        undone = change(seed_mac,accepted,"undo",action_id=accepted["audit"][0]["action_id"])
        assert call(cognition,owner=seed_phone) == undone
        assert undone["private_hypotheses"][0]["key"] == "breaks" and "ZC404" not in seed_prompt()
        call(cognition, owner="owner-b", expected=404)

        personality = seed_path + "/developer/personality"
        relation = seed_path + "/developer/relationship"
        first = call(personality, owner=seed_mac)
        base = {**first["base_point"], "trust":0.173}
        saved = call(personality,{"revision":first["debug_revision"],"base_point":base},method="PUT",owner=seed_mac)
        assert call(personality,owner=seed_phone) == saved and saved["base_point"] == base
        assert '"trust":0.173' in seed_prompt().replace(r'\"','"')
        layer2 = call(relation,owner=seed_phone)
        values = call(relation,{"revision":layer2["revision"],"values":{"valence":-0.347}},method="PUT",owner=seed_phone)
        assert call(relation,owner=seed_mac) == values and values["values"]["valence"] == -0.347
        assert "-0.347" in seed_prompt()
        call(personality, {"revision":first["debug_revision"],"base_point":base}, method="PUT", owner=seed_mac, expected=409)
        events = call(personality,owner=seed_phone)
        deltas = [{**item,"arousal":0.473} if item["delta_type"]=="PRAISE" else item for item in events["event_deltas"]]
        event_save = call(personality,{"revision":events["debug_revision"],"event_deltas":deltas},method="PUT",owner=seed_phone)
        assert call(personality,owner=seed_mac) == event_save and event_save["event_deltas"] == deltas
        assert "0.473" in seed_prompt()
        with psycopg.connect(DSN) as db:
            assert db.execute("SELECT background_enabled FROM game_role WHERE role_id=%s",(seed_role,)).fetchone() == (False,)
            assert not db.execute("SELECT count(*) FROM game_job WHERE account_id=%s AND model_dispatched_at IS NOT NULL",(seed_owner,)).fetchone()[0]
        print("共享角色了解四项操作、实读对话输入、开发者三项保存与导出初始记忆通过，零上游调用",flush=True)
        personal_owner = "personal-shared"
        mac, phone = personal_owner+"|mac", personal_owner+"|phone"
        personal_role = str(uuid4())
        personal_path = f"roles/{personal_role}"
        call("roles", {"role_id":personal_role,"name":"个人模型验收","timezone":"Asia/Taipei",
                       "native_shared":True,"profile":{"background":"个人模型验收标记"}}, owner=mac, expected=201)
        with psycopg.connect(DSN,autocommit=True) as personal_db:
            personal_db.execute(
                "UPDATE game_role SET background_enabled=true,next_life_at=now()+interval '1 hour' WHERE account_id=%s AND role_id=%s",
                (personal_owner,personal_role),
            )
            first = {"request_id":str(uuid4()),"text":"约定暗号是蓝色窗纸 372","device_model":True}
            a = call(f"{personal_path}/messages", first, owner=mac, expected=202)
            assert a == call(f"{personal_path}/messages", first,owner=mac, expected=202)
            call(f"{personal_path}/messages", first, owner=phone, expected=409)
            call(f"{personal_path}/messages", {**first,"device_model":False}, owner=mac, expected=409)
            op = {"request_id":first["request_id"]}
            job = f"jobs/{a['job_id']}"
            call(job+"/device-input", op, owner=phone, expected=404)
            call(job+"/device-input", op, owner="owner-b", expected=404)
            call(job+"/device-input", {"request_id":str(uuid4())}, owner=mac, expected=404)
            prepared = call(job+"/device-input", op, owner=mac)
            assert prepared["state"]=="ready" and prepared["payload"]["messages"][-1]["content"]==first["text"]
            assert call(job+"/device-input",op,owner=mac)==prepared
            parts = [{"text":"已确认，蓝色窗纸 372","type":"text","delay_seconds":0.8}]
            result = {**op,"state":"succeeded","parts":parts}
            call(job+"/device-result", result, method="PUT",owner=phone,expected=404)
            assert call(job+"/device-result",result,method="PUT",owner=mac)=={"state":"succeeded"}
            assert call(job+"/device-result",result,method="PUT",owner=mac)=={"state":"succeeded"}
            call(job+"/device-result",{**result,"parts":[{**parts[0],"text":"较晚的不同结果"}]},method="PUT",owner=mac,expected=409)
            seen = call(personal_path+"/messages",owner=phone)["messages"]
            assert len(seen)==2 and seen[-1]["segments"]==parts
            second = {"request_id":str(uuid4()),"text":"暗号是什么","device_model":True}
            b = call(personal_path+"/messages",second,owner=phone,expected=202)
            job2 = f"jobs/{b['job_id']}"
            op2 = {"request_id":second["request_id"]}
            assert any("蓝色窗纸 372" in item["content"] for item in call(job2+"/device-input",op2,owner=phone)["payload"]["messages"][:-1])
            assert call(job2+"/device-result",{**op2,"state":"uncertain"},method="PUT",owner=phone)=={"state":"uncertain"}
            retry={"request_id":str(uuid4())}
            call(job2+"/regenerate",retry,owner=mac,expected=403)
            r = call(job2+"/regenerate",retry,owner=phone,expected=202)
            assert r == call(job2+"/regenerate",retry,owner=phone,expected=202)
            retry_path=f"jobs/{r['job_id']}"
            assert call(retry_path+"/device-input",retry,owner=phone)["state"]=="ready"
            call(retry_path+"/device-result",{**retry,"state":"succeeded","parts":parts},method="PUT",owner=phone)
            assert personal_db.execute(
                "SELECT kind,count(*) FROM game_job WHERE account_id=%s GROUP BY kind", (personal_owner,)
            ).fetchall()==[("chat",3)]
            assert not any("个人模型验收标记" in json.dumps(payload,ensure_ascii=False) for _,payload in REQUESTS)
            assert len(call(personal_path+"/messages",owner=mac)["messages"])==4
            print("个人回合发起设备校验、双端顺序、幂等结果、手动重试及零官方网关通过",flush=True)
        shared_owner = "native-shared-isolated"
        shared_role = str(uuid4())
        draft = {"role_id": shared_role, "name": "共享合成角色", "timezone": "Asia/Taipei",
                 "native_shared": True, "profile": {"background": "合成背景", "interaction_mode": "remote"}}
        shared_path = f"roles/{shared_role}"
        assert call("account/snapshot", owner=shared_owner) == {"position": 0, "roles": [], "deleted_roles": []}
        with ThreadPoolExecutor(max_workers=2) as executor:
            creates = list(executor.map(lambda _: call("roles", draft, owner=shared_owner, expected=201), range(2)))
        assert creates[0] == creates[1] and creates[0]["role_id"] == shared_role
        initial = call("account/snapshot", owner=shared_owner)
        assert initial["position"] == 1 and len(initial["roles"]) == 1
        assert call("account/snapshot", owner="owner-b") == {"position": 0, "roles": [], "deleted_roles": []}
        assert call("account/changes", owner="owner-b")["changes"] == []
        patch = {"profile_revision": 1, "name": "双端修改角色", "profile": {"background": "新版"}}
        call(f"{shared_path}/profile", patch, method="PUT", owner="owner-b", expected=404)
        assert call(f"{shared_path}/profile", patch, method="PUT", owner=shared_owner)["profile_revision"] == 2
        call(f"{shared_path}/profile", {**patch, "name": "陈旧编辑"}, method="PUT", owner=shared_owner, expected=409)
        assert call("roles", draft, owner=shared_owner, expected=201) == creates[0]
        assert initial["roles"][0]["background_enabled"] is False
        shared_first = {"request_id": str(uuid4()), "text": "记住茶杯是天蓝色的，写着 738"}
        shared_ack = call(f"{shared_path}/messages", shared_first, owner=shared_owner, expected=202)
        assert call(f"{shared_path}/messages", shared_first, owner=shared_owner, expected=202) == shared_ack
        wait(lambda: call(f"jobs/{shared_ack['job_id']}", owner=shared_owner)["state"] == "succeeded",
             "共享角色聊天结果已持久化")
        changes = call("account/changes?after=1", owner=shared_owner)
        assert [change["position"] for change in changes["changes"]] == [2, 3, 4]
        assert [change["kind"] for change in changes["changes"]] == ["role", "message", "message"]
        assert [row["cursor"] for row in call(f"{shared_path}/messages", owner=shared_owner)["messages"]] == [
            change["message_cursor"] for change in changes["changes"][1:]]
        assert changes["changes"][1]["message"]["segments"][0]["text"] == shared_first["text"]
        assert call("account/snapshot", owner=shared_owner)["roles"][0]["message_head"] == changes["changes"][2]["message_cursor"]
        with psycopg.connect(DSN, autocommit=True) as db:
            assert db.execute("SELECT kind FROM game_job WHERE account_id=%s", (shared_owner,)).fetchall() == [("chat",)]
        # 合成的 64×64 灰色 JPEG。
        reference = (
            "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHB"
            "wgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCABAAEABAREA/8QAFQABAQAAAAAAAAAA"
            "AAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAA/AKwAAAAAAAAAAAAAAAAAAAAD/9"
            "k="
        )
        reference_ids = call(f"{shared_path}/references", {"jpeg":reference}, owner=shared_owner)
        assert len(reference_ids)==1
        assert call(f"{shared_path}/references", {"jpeg":reference}, owner=shared_owner)==reference_ids
        assert call(f"{shared_path}/references", owner=shared_owner)==reference_ids
        reference_path = f"{shared_path}/references/{reference_ids[0]}"
        assert call(reference_path, owner=shared_owner)["content"]==reference
        call(reference_path, owner="owner-b", expected=404)
        avatar_id = str(uuid4())
        avatar_start = {"request_id": avatar_id, "media_revision": 0, "profile_revision": 2}
        with ThreadPoolExecutor(max_workers=2) as executor:
            avatars = list(executor.map(lambda value: call(f"{shared_path}/avatar", value, owner=shared_owner),
                                        [avatar_start, {**avatar_start, "request_id": str(uuid4())}]))
        ident = avatars[0]["task_id"]
        assert avatars[1]["task_id"] == ident and len(AVATAR_REQUESTS) == 1
        assert list(AVATAR_REFERENCES.values())==[[reference]]
        assert call(f"{shared_path}/avatar", owner=shared_owner)[0]["state"] == "succeeded"
        assert call(f"{shared_path}/avatar", owner=shared_owner)[0]["state"] == "succeeded"
        avatar_snapshot = call("account/snapshot", owner=shared_owner)
        assert avatar_snapshot["position"] == 5 and avatar_snapshot["roles"][0]["media_revision"] == 1
        asset = avatar_snapshot["roles"][0]["avatar_asset_id"]
        link = f"{shared_path}/avatars/{asset}/thumbnail"
        assert call(link, owner=shared_owner)["url"] == "https://example.com/private-avatar"
        call(link, owner="owner-b", expected=404)
        cancellation = call(f"{shared_path}/avatar", {"request_id": str(uuid4()), "media_revision": 1,
                            "profile_revision": 2}, owner=shared_owner)
        CANCELLED_AVATARS[(shared_path.rsplit("/", 1)[1], cancellation["task_id"].replace("-", ""))] = 1795651904000
        cancelled = call(f"avatar-jobs/{cancellation['task_id']}", method="DELETE", owner=shared_owner)
        assert cancelled["phase"]=="cancel_unsent"
        assert call(f"{shared_path}/avatar", owner=shared_owner)[0]["state"] == "cancelled"
        assert call("account/snapshot", owner=shared_owner)["roles"][0]["avatar_asset_id"] == asset
        third = call(f"{shared_path}/avatar", {"request_id":str(uuid4()),"media_revision":1,
                     "profile_revision":2}, owner=shared_owner)
        assert third["task_id"] not in {cancellation["task_id"],ident} and len(AVATAR_REQUESTS)==3
        call(f"avatar-jobs/{third['task_id']}", method="DELETE", owner=shared_owner)
        assert call(reference_path, method="DELETE", owner=shared_owner)==[]

        device_a, device_b = str(uuid4()), str(uuid4())
        meta_a = {"source_key":"a"*64,"kind":"workshop","state":"queued","created_ms":120,
                  "role":shared_path.rsplit("/",1)[1],"finished_ms":None,"progress":0}
        meta_b = {**meta_a,"source_key":"b"*64,"state":"succeeded","finished_ms":130,"progress":100}
        for device, meta in ((device_a,meta_a),(device_b,meta_b),(device_a,meta_a)):
            call("account/activity", {"device_scope":device,"tasks":[meta]}, method="PUT", owner=shared_owner)
        call("account/activity", {"device_scope":device_a,"tasks":[{**meta_a,"prompt":"private"}]},
             method="PUT", owner=shared_owner, expected=422)
        view_a = call(f"account/activity?device_scope={device_a}", owner=shared_owner)["tasks"]
        view_b = call(f"account/activity?device_scope={device_b}", owner=shared_owner)["tasks"]
        assert [row["source_key"] for row in view_a if row["key"].startswith("device:")]==[meta_b["source_key"]]
        assert [row["source_key"] for row in view_b if row["key"].startswith("device:")]==[meta_a["source_key"]]
        assert sorted(row["state"] for row in view_b if row["kind"]=="avatar")==["cancelled","cancelled","succeeded"]
        first_cancelled = next(row for row in view_b if row.get("id") == cancellation["task_id"].replace("-", ""))
        later_cancelled = next(row for row in view_b if row.get("id") == third["task_id"].replace("-", ""))
        assert first_cancelled["dispatch"] == "not_sent" and first_cancelled["fee"] == "0"
        assert first_cancelled["finished_ms"] and "fee" not in later_cancelled
        assert len(AVATAR_REQUESTS) == 3
        assert any(row["kind"]=="chat_reply" and row["state"]=="succeeded" for row in view_b)
        assert call("account/activity", owner="private-activity-unrelated")["tasks"]==[]
        before_contact = call("account/snapshot", owner=shared_owner)["position"]
        with psycopg.connect(DSN, autocommit=True) as contact_db:
            contact_db.execute("""UPDATE game_role SET background_enabled=true,next_life_at=now()+interval '1 hour',
                                  profile=profile || '{"contact_enabled":true}' WHERE account_id=%s AND role_id=%s""",
                               (shared_owner, shared_role))
            submitted = {}
            for offset in (0, 310):
                cursor, expires = contact_db.execute("""INSERT INTO game_message(account_id,role_id,request_id,speaker,origin,segments,created_at)
                    VALUES(%s,%s,gen_random_uuid(),'role','contact','[{"type":"text","text":"合成桌面通知"}]',
                           now()-make_interval(secs=>%s))
                    RETURNING cursor,floor(extract(epoch FROM created_at))::bigint+300""",
                    (shared_owner, shared_role, offset)).fetchone()
                submitted[cursor] = expires if offset == 0 else None
            changes = call(f"account/changes?after={before_contact}", owner=shared_owner)["changes"]
            def notice_dates(rows):
                return {row["message_cursor"]: row["message"]["notice_expires_at"] for row in rows
                        if row["message_cursor"] in submitted}
            assert notice_dates(changes) == submitted
            contact_db.execute("""UPDATE game_role SET background_enabled=false,
                                  profile=profile || '{"contact_enabled":false}' WHERE account_id=%s AND role_id=%s""",
                               (shared_owner, shared_role))
            changes = call(f"account/changes?after={before_contact}", owner=shared_owner)["changes"]
            assert notice_dates(changes) == dict.fromkeys(submitted)
        call(f"{shared_path}/grant", {"revision": 2, "enabled": False, "background": False},
             method="PUT", owner=shared_owner, expected=400)
        deletion_path = f"{shared_path}/deletion"
        call(deletion_path, {}, owner="owner-b", expected=404)
        first = call(deletion_path, {}, owner=shared_owner)
        assert first["wait_seconds"] == 10
        confirmation = {"confirmation":first["confirmation"]}
        call(deletion_path, confirmation, method="PUT", owner=shared_owner, expected=409)
        call(deletion_path, confirmation, method="DELETE", owner=shared_owner)
        assert len(call("account/snapshot", owner=shared_owner)["roles"]) == 1
        second = call(deletion_path, {}, owner=shared_owner)
        call(deletion_path, confirmation, method="PUT", owner=shared_owner, expected=409)
        confirmation = {"confirmation":second["confirmation"]}
        call(deletion_path, confirmation, method="PUT", owner=shared_owner+"|other-device", expected=409)
        call(deletion_path, confirmation, method="PUT", owner=shared_owner, expected=409)
        time.sleep(10.05)
        assert len(call("account/snapshot", owner=shared_owner)["roles"]) == 1
        before_purge = len(REQUESTS)
        result = call(deletion_path, confirmation, method="PUT", owner=shared_owner)
        assert result == {"deleted":False,"cleanup_pending":True}
        remote = shared_path.rsplit("/",1)[1]
        removed = call("account/changes?after=0", owner=shared_owner)
        assert removed["position"] >= 6
        assert all(item["kind"] == "role" and item["role"]["deleted"] and item["message"] is None
                   for item in removed["changes"])
        after = call("account/snapshot", owner=shared_owner)
        assert after["position"] == removed["position"] and not after["roles"] and after["deleted_roles"] == [remote]
        for suffix in ("timeline", "references", "card-seeds"):
            call(f"{shared_path}/{suffix}", owner=shared_owner, expected=404)
        call("roles", {**draft,"role_id":remote}, owner=shared_owner, expected=409)
        call("account/activity", {"device_scope":device_a,"tasks":[meta_a]}, method="PUT", owner=shared_owner)
        assert call("account/activity", owner=shared_owner)["tasks"] == []
        with psycopg.connect(DSN) as db:
            for table in ("game_role","game_fact","game_job","game_message","game_role_reference","game_shared_avatar","game_memory",
                          "game_plan","game_diary","game_recall_vector","game_timeline_version","game_cognition_observation",
                          "game_cognition_action","game_role_developer"):
                assert db.execute(f"SELECT count(*) FROM {table} WHERE account_id=%s AND role_id=%s",
                                  (shared_owner,remote)).fetchone()[0] == 0, table
            db.execute("UPDATE game_deleted_role SET next_cleanup_at=now() WHERE account_id=%s AND role_id=%s",
                       (shared_owner,remote))
        assert call(deletion_path, confirmation, method="PUT", owner=shared_owner)["deleted"]
        assert call(deletion_path, confirmation, method="PUT", owner=shared_owner)["deleted"]
        assert len(ROLE_PURGES) == 2 and ROLE_PURGES[0] == ROLE_PURGES[1] and len(REQUESTS) == before_purge
        crop_owner = "native-crops-isolated"
        crop_role = str(uuid4())
        crop_path = f"roles/{crop_role}/avatar-crops"
        call("roles", {**draft, "role_id": crop_role}, owner=crop_owner, expected=201)
        body = {"operation_id": str(uuid4()), "media_revision": 0, "original_asset_id": None,
                "original": "synthetic", "portrait": "fail", "thumbnail": "synthetic"}
        calls_before = len(AVATAR_REQUESTS)
        call(crop_path, body, method="PUT", owner="owner-b", expected=404)
        call(crop_path, body, method="PUT", owner=crop_owner, expected=503)
        unchanged_crop = call("account/snapshot", owner=crop_owner)
        assert unchanged_crop["position"] == 1 and unchanged_crop["roles"][0]["avatar_asset_id"] is None
        body["portrait"] = "synthetic"
        saved_crop = call(crop_path, body, method="PUT", owner=crop_owner)
        assert saved_crop["media_revision"] == 1 and len(CROP_WRITES) == 2
        assert call(crop_path, body, method="PUT", owner=crop_owner) == saved_crop
        changes_crop = call("account/changes?after=1", owner=crop_owner + "|device-b")
        assert len(changes_crop["changes"]) == 1
        assert changes_crop["changes"][0]["role"]["avatar_asset_id"] == saved_crop["asset_id"]
        recrop = {**body, "operation_id": str(uuid4()), "media_revision": 1,
                  "original": None, "original_asset_id": saved_crop["asset_id"]}
        current_crop = call(crop_path, recrop, method="PUT", owner=crop_owner+"|device-b")
        call(crop_path, body, method="PUT", owner=crop_owner, expected=409)
        assert current_crop["media_revision"] == 2 and len(CROP_WRITES) == 3 and len(AVATAR_REQUESTS) == calls_before

        retry_owner = "native-shared-retry-isolated"
        retry_role = str(uuid4())
        call("roles", {**draft, "role_id": retry_role}, owner=retry_owner, expected=201)
        retry_path = f"roles/{retry_role}"
        player_turn = str(uuid4())
        original = call(f"{retry_path}/messages", {"request_id": player_turn, "text": "测试原回合限流"},
                        owner=retry_owner, expected=202)
        wait(lambda: call(f"jobs/{original['job_id']}", owner=retry_owner)["state"] == "failed", "原回复确认失败")
        failed = call("account/changes?after=2", owner=retry_owner)
        assert len(failed["changes"]) == 1
        state = failed["changes"][0]["message"]["attempt"]
        assert state == {"state": "failed", "can_regenerate": True, "turn_request_id": player_turn,
                         "job_id": original["job_id"]}
        assert call("account/changes?after=2", owner="owner-b")["changes"] == []
        retry_command = {"request_id": str(uuid4())}
        regenerate = f"jobs/{original['job_id']}/regenerate"
        call(regenerate, retry_command, owner="owner-b", expected=404)
        with ThreadPoolExecutor(max_workers=2) as executor:
            repeats = list(executor.map(lambda _: call(regenerate, retry_command, owner=retry_owner, expected=202), range(2)))
        assert repeats[0] == repeats[1] and repeats[0]["turn_request_id"] == player_turn
        wait(lambda: call(f"jobs/{repeats[0]['job_id']}", owner=retry_owner)["state"] == "succeeded", "重试回复已入库")
        updated = call(f"account/changes?after={failed['position']}", owner=retry_owner)
        assert [(x["message"]["speaker"], x["message"]["request_id"]) for x in updated["changes"]] == [
            ("player", player_turn), ("player", player_turn), ("role", player_turn)]
        assert updated["changes"][0]["message"]["attempt"]["state"] == "succeeded"
        assert not updated["changes"][1]["message"]["attempt"]["can_regenerate"]
        thread = call(f"{retry_path}/messages", owner=retry_owner)["messages"]
        assert [(row["speaker"], row["request_id"]) for row in thread] == [("player", player_turn), ("role", player_turn)]
        call(regenerate, {"request_id": str(uuid4())}, owner=retry_owner, expected=409)
        role = str(uuid4())
        call("roles", {"role_id": role, "name": "线上合成角色", "timezone": "Asia/Taipei",
                       "background": True, "profile": {"identity": "种植爱好者", "interest": "养花",
                       "interest_enabled": True, "contact_enabled": True, "quiet_start": "00:00",
                       "quiet_end": "00:00"}}, expected=201)
        path = f"roles/{role}"
        listed = call("roles")["roles"][0]
        assert "facts_epoch" not in listed and "next_life_at" not in listed
        assert call("roles", owner=CACHED_TOKEN)["roles"][0]["role_id"] == role
        call(f"{path}/messages", owner=CACHED_TOKEN)
        assert IDENTITY_REQUESTS.count(CACHED_TOKEN) == 1
        call(f"{path}/grant", {"revision": 1, "enabled": True, "background": True}, method="PUT", owner=CACHED_TOKEN)
        assert IDENTITY_REQUESTS.count(CACHED_TOKEN) == 2
        assert not call("roles", owner="owner-b")["roles"]
        assert call(f"{path}/messages", owner="owner-b", expected=404)
        assert call(f"{path}/failed-jobs", owner="owner-b") == {"jobs": [], "next": None}
        assert call(f"{path}/grant", {"revision": 1, "enabled": True, "background": True}, method="PUT")["grant_revision"] == 1
        call(f"{path}/grant", {"revision": 1, "enabled": True, "background": False}, method="PUT", expected=409)
        call("roles", {"role_id": str(uuid4()), "name": "输入校验", "timezone": "Asia/Taipei",
                       "profile": {"identity": "无效\x00设定"}}, expected=400)
        for invalid_profile in ({"identity": "字" * 4001}, {"extra": "未知字段"}):
            call("roles", {"role_id": str(uuid4()), "name": "设定校验", "timezone": "Asia/Taipei",
                           "profile": invalid_profile}, expected=400)
        call(f"{path}/messages", {"request_id": str(uuid4()), "text": "无效\x00消息"}, expected=400)
        first = {"request_id": str(uuid4()), "text": "我现在在回家路上，下午改去书店"}
        ack = call(f"{path}/messages", first, expected=202)
        assert call(f"{path}/messages", first, expected=202) == ack
        call(f"{path}/messages", {**first, "text": "同号不同内容"}, expected=409)
        wait(lambda: call(f"jobs/{ack['job_id']}")["state"] == "succeeded", "聊天回复已持久化")
        assert call(f"{path}/messages", first, expected=202) == ack
        call(f"{path}/messages", {**first, "text":"完成后同号不同正文"}, expected=409)
        player, reply = call(f"{path}/messages")["messages"]
        assert player["segments"] == [{"type":"text", "text":first["text"], "delay_seconds":0}]
        assert [part["type"] for part in reply["segments"]] == ["text", "action"]

        with psycopg.connect(DSN, autocommit=True) as db:
            # 晚间后台会同时准备明天的计划，只有当地今天的计划可满足本次页面读取。
            wait(lambda: db.execute("""SELECT 1 FROM game_plan JOIN game_role USING(account_id,role_id)
                                    WHERE role_id=%s AND local_day=(now() AT TIME ZONE timezone)::date""",
                                    (role,)).fetchone(), "离线角色已发布当地今天的计划")
            automatic = call("account/activity")["tasks"]
            assert any(row["kind"]=="schedule" and row["state"]=="succeeded" and row["role"]==role
                       for row in automatic)
            plans = call(f"{path}/plans")
            assert plans["entries"][0]["title"] == "去书店挑画册" and plans["blocks"]
            local_day = db.execute("SELECT (now() AT TIME ZONE timezone)::date FROM game_role WHERE role_id=%s",
                                   (role,)).fetchone()[0]
            future = local_day + timedelta(days=1)
            call(f"{path}/plans?day={future}", expected=404)
            next_month = (local_day.replace(day=28) + timedelta(days=4)).replace(day=1)
            call(f"{path}/plans?month={next_month:%Y-%m}", expected=404)
            call(f"{path}/plans", owner="owner-b", expected=404)
            db.execute("UPDATE game_role SET next_life_at=now() WHERE role_id=%s", (role,))
            if not CONTACT_STARTED.wait(36):
                jobs = db.execute("SELECT kind,state,result FROM game_job WHERE role_id=%s ORDER BY created_at", (role,)).fetchall()
                roles = db.execute("SELECT next_life_at, now(), timezone FROM game_role WHERE role_id=%s", (role,)).fetchall()
                raise AssertionError(("主动联系未进入平台", jobs, roles, [kind for kind,_ in REQUESTS]))
            latest = call(f"{path}/messages", {"request_id": str(uuid4()), "text": "我已经到家了"}, expected=202)
            CONTACT_RELEASE.set()
            wait(lambda: call(f"jobs/{latest['job_id']}")["state"] == "succeeded", "新消息已完成")
            wait(lambda: db.execute("SELECT 1 FROM game_job WHERE role_id=%s AND kind='contact' AND state='succeeded'",
                                    (role,)).fetchone(), "过时联系已收尾")
            assert db.execute("SELECT count(*) FROM game_message WHERE role_id=%s AND origin='contact'", (role,)).fetchone()[0] == 0
            assert db.execute("SELECT count(*) FROM game_job WHERE role_id=%s AND kind='push'", (role,)).fetchone()[0] == 0

            def memory():
                facts = call(f"{path}/timeline")["facts"]
                return next((fact for fact in facts if fact["kind"] == "life" and fact["summary"]), None)

            fact = wait(memory, "经历已整理出有效记忆")
            assert fact["body"]["interest"] == "养花"
            assert fact["body"]["interest_progress"] == {"number":1,"status":"active",
                "result":"在书店选到养花笔记","review":"先整理现有植株的记录","next_step":"给植株补光"}
            call(f"{path}/facts/{fact['fact_id']}", {"revision": fact["revision"], "correction": None}, method="PUT")
            assert all(item["fact_id"] != fact["fact_id"] for item in call(f"{path}/timeline")["facts"])
            work.terminate()
            work.wait(10)
            start("background", background)
            wait(lambda: ready(background), "后台重启")
            assert db.execute("SELECT count(*) FROM game_fact WHERE role_id=%s AND kind='life'", (role,)).fetchone()[0] == 1
            assert len([row for row in REQUESTS if row[0] == "life"]) == 1
            for grant, enabled in [(2, False), (3, True)]:
                call(f"{path}/grant", {"revision":grant,"enabled":True,"background":enabled},method="PUT")
            wait(lambda: db.execute("SELECT next_life_at>now() FROM game_role WHERE role_id=%s", (role,)).fetchone() == (True,),
                 "后台重新授权后已重排")
            assert db.execute("SELECT count(*) FROM game_job WHERE role_id=%s AND kind='life'", (role,)).fetchone()[0] == 1

            recall_role = uuid4()
            recall_path = f"roles/{recall_role}"
            call("roles", {"role_id": str(recall_role), "name": "上下文验收", "timezone": "Asia/Taipei",
                           "background": False, "profile": {}}, expected=201)
            source = uuid4()
            db.execute("""INSERT INTO game_fact (account_id,role_id,fact_id,kind,local_day,body)
                          VALUES ('owner-a',%s,%s,'life',%s,'{"experience":"在植物园看了兰花"}')""",
                       (recall_role, source, local_day))
            call(f"{recall_path}/facts/{source}", {"revision": 1, "correction": "改约周五去云杉书店"}, method="PUT")
            for day, revision, label in ((local_day, 2, "日记回忆证据甲"),
                                         (local_day - timedelta(days=1), 1, "过期版本证据乙")):
                db.execute("""INSERT INTO game_diary (account_id,role_id,local_day,body,source_versions)
                              VALUES ('owner-a',%s,%s,%s,jsonb_build_array(jsonb_build_object('id',%s::text,'revision',%s::int)))""",
                           (recall_role, day, label, str(source), revision))

            def recall_chat(text):
                before = len(REQUESTS)
                response = call(f"{recall_path}/messages", {"request_id": str(uuid4()), "text": text}, expected=202)
                wait(lambda: call(f"jobs/{response['job_id']}")["state"] == "succeeded", "上下文聊天已完成")
                calls = REQUESTS[before:]
                prompt = next(payload for purpose, payload in calls if purpose == "chat")
                return json.dumps(prompt, ensure_ascii=False), [purpose for purpose, _ in calls]

            mode_path = "account/recall-mode"
            rebuild_path = f"{recall_path}/recall-rebuild"
            assert call(mode_path) == {"mode": "hybrid"}
            PERMISSIONS.remove("models.personal")
            call(mode_path, expected=403)
            PERMISSIONS.append("models.personal")
            call(mode_path, {"mode": "device"}, method="PUT", expected=422)
            call(mode_path, {"mode": "full_text", "key": "extra"}, method="PUT", expected=422)
            assert call(mode_path, {"mode": "full_text"}, method="PUT") == {"mode": "full_text"}
            assert call(mode_path, owner="owner-b") == {"mode": "hybrid"}
            call(rebuild_path, method="POST", expected=400)

            basic, basic_calls = recall_chat("还记得云杉书店的约定吗")
            assert "改约周五去云杉书店" in basic and "日记回忆证据甲" not in basic
            assert "recall_chat" not in basic_calls
            assert call(f"{recall_path}/context", {"enhanced": True}, method="PUT")["enhanced"]
            full_text, full_text_calls = recall_chat("那家云杉书店的约定还有什么细节")
            assert "改约周五去云杉书店" in full_text and "recall_chat" not in full_text_calls
            assert db.execute("SELECT count(*) FROM game_recall_vector WHERE role_id=%s", (recall_role,)).fetchone()[0] == 0

            call(mode_path, {"mode": "hybrid"}, method="PUT")
            expanded, expanded_calls = recall_chat("那家云杉书店的约定还有什么细节")
            assert expanded_calls.count("recall_chat") == 1
            assert all(value in expanded for value in ("改约周五去云杉书店", "日记回忆证据甲", "还记得云杉书店的约定吗"))
            assert "过期版本证据乙" not in expanded
            assert db.execute("SELECT count(*) FROM game_recall_vector WHERE role_id=%s", (recall_role,)).fetchone()[0] > 0

            call(rebuild_path, method="POST", owner="owner-b", expected=404)
            epoch = db.execute("SELECT facts_epoch FROM game_role WHERE role_id=%s", (recall_role,)).fetchone()[0]
            assert call(rebuild_path, method="POST") == {"status": "queued"}
            assert db.execute("SELECT facts_epoch FROM game_role WHERE role_id=%s", (recall_role,)).fetchone()[0] == epoch + 1
            assert db.execute("SELECT count(*) FROM game_recall_vector WHERE role_id=%s", (recall_role,)).fetchone()[0] == 0

            assert not call(f"{recall_path}/context", {"enhanced": False}, method="PUT")["enhanced"]
            call(mode_path, {"mode": "semantic"}, method="PUT")
            reset, reset_calls = recall_chat("请重述云杉书店的约定")
            assert "改约周五去云杉书店" in reset and "日记回忆证据甲" not in reset
            assert reset_calls.count("recall_chat") == 1
            assert db.execute("SELECT count(*) FROM game_recall_vector WHERE role_id=%s", (recall_role,)).fetchone()[0] > 0

            db.execute("""INSERT INTO game_fact (account_id,role_id,fact_id,kind,local_day,body)
                          VALUES ('owner-a',%s,%s,'life',%s,'{"experience":"向量不可用时只保留用户纠正，纯词法证据"}')""",
                       (recall_role, uuid4(), local_day))
            unavailable, unavailable_calls = recall_chat("向量不可用时只保留用户纠正")
            assert unavailable_calls.count("recall_chat") == 1
            assert "改约周五去云杉书店" in unavailable and "纯词法证据" not in unavailable
            call(mode_path, {"mode": "hybrid"}, method="PUT")
            current_fact = next(item for item in call(f"{recall_path}/timeline")["facts"] if item["fact_id"] == str(source))
            assert db.execute("""SELECT count(*) FROM game_fact WHERE role_id=%s AND kind='chat' AND NOT forgotten
               AND body->'context_sources' @> jsonb_build_array(jsonb_build_object('id',%s::text,'revision',2))""",
               (recall_role,str(source))).fetchone()[0] > 0
            call(f"{recall_path}/facts/{source}", {"revision": current_fact["revision"], "correction": None}, method="PUT")
            assert db.execute("SELECT count(*) FROM game_recall_vector WHERE role_id=%s", (recall_role,)).fetchone()[0] == 0
            assert not call(f"{recall_path}/timeline")["diaries"]
            removed, _ = recall_chat("你记得我约的那个地方吗")
            assert "改约周五去云杉书店" not in removed and "日记回忆证据甲" not in removed

            call(f"{recall_path}/changes", owner="owner-b", expected=404)
            marker = call(f"{recall_path}/changes?after=0&timeline=-1")
            assert marker["cursor"] > 0 and marker["timeline"] > 0
            with ThreadPoolExecutor(max_workers=1) as executor:
                started = time.monotonic()
                pending = executor.submit(call, f"{recall_path}/changes?after={marker['cursor']}&timeline={marker['timeline']}", timeout=6)
                time.sleep(2.2)
                assert not pending.done(), "空闲时保持单一变化请求"
                sent = call(f"{recall_path}/messages", {"request_id": str(uuid4()), "text": "连线后收到这一条"}, expected=202)
                change = pending.result(timeout=3)
                assert time.monotonic() - started < 5 and change["cursor"] >= sent["cursor"]
            wait(lambda: call(f"jobs/{sent['job_id']}")["state"] == "succeeded", "新增消息回复")
            # 模拟客户端已经断开，沿原游标接回持久消息。
            resumed = call(f"{recall_path}/changes?after={marker['cursor']}")
            page = call(f"{recall_path}/messages?after={marker['cursor']}")
            assert resumed["timeline"] is None and resumed["cursor"] == page["next_cursor"]
            assert [row["cursor"] for row in page["messages"]] == [sent["cursor"], resumed["cursor"]]
            with ThreadPoolExecutor(max_workers=1) as executor:
                current = call(f"{recall_path}/changes?after=0&timeline=-1")
                pending = executor.submit(call, f"{recall_path}/changes?after={current['cursor']}&timeline={current['timeline']}", timeout=6)
                time.sleep(.2)
                written = db.execute("""INSERT INTO game_diary (account_id,role_id,local_day,body,source_versions)
                    SELECT account_id,role_id,local_day,'日记发生变化',
                      jsonb_build_array(jsonb_build_object('id',fact_id,'revision',revision))
                    FROM game_fact WHERE role_id=%s AND NOT forgotten ORDER BY created_at DESC LIMIT 1""",
                    (recall_role,))
                assert written.rowcount == 1
                changed = pending.result(timeout=3)
                assert changed["cursor"] == current["cursor"] and changed["timeline"] > current["timeline"]

            attachment = str(uuid4())
            upload_path = f"{recall_path}/attachments/{attachment}"
            shape = {"media_type":"image/png", "width":2, "height":3, "size":500}
            assert not call(upload_path, shape)["ready"]
            command = {"request_id":str(uuid4()), "text":"看看我的照片", "attachment_id":attachment}
            call(f"{recall_path}/messages", {**command, "text": "普通消息" * 12000}, expected=413)
            call(f"{recall_path}/messages", command, expected=404)
            assert call(upload_path, {}, method="PUT")["ready"]
            call(f"{path}/messages", command, expected=404)
            image_before = len(REQUESTS)
            attached = call(f"{recall_path}/messages", command, expected=202)
            assert call(f"{recall_path}/messages", command, expected=202) == attached
            wait(lambda: call(f"jobs/{attached['job_id']}")["state"] == "succeeded", "视觉回复完成")
            visual = [payload for purpose,payload in REQUESTS[image_before:] if purpose=="vision"]
            assert len(visual) == 1 and visual[0]["messages"][-1]["content"][-1] == {"type":"image_ref","asset_id":attachment}
            follow, follow_calls = recall_chat("说到那一次，你觉得怎么样？")
            assert "图里有蓝色的纸船" in follow and "image_ref" not in follow and "vision" not in follow_calls
            review_before = len(REQUESTS)
            review = {"request_id":str(uuid4()), "text":"仔细看看纸船上写了什么", "review_attachment_id":attachment}
            requested = call(f"{recall_path}/messages", review, expected=202)
            wait(lambda: call(f"jobs/{requested['job_id']}")["state"] == "succeeded", "追问重读原图")
            assert [call[0] for call in REQUESTS[review_before:]].count("vision") == 1
            original = {"id": attached["job_id"], "revision": 1}
            assert original in db.execute(
                "SELECT body->'context_sources' FROM game_fact WHERE account_id='owner-a' AND role_id=%s AND fact_id=%s",
                (recall_role, requested["job_id"]),
            ).fetchone()[0]
            db.execute("""INSERT INTO game_message(account_id,role_id,request_id,speaker,segments)
                SELECT 'owner-a',%s,gen_random_uuid(),'player',
                       '[{"type":"text","text":"合成日常消息","delay_seconds":0}]'
                FROM generate_series(1,18)""", (recall_role,))
            CHAT_STARTED.clear()
            CHAT_RELEASE.clear()
            in_flight = {**review, "request_id": str(uuid4()), "text": "请重看这张旧照片"}
            try:
                pending = call(f"{recall_path}/messages", in_flight, expected=202)
                assert CHAT_STARTED.wait(12), "原图已纳入在途生成"
                frozen = db.execute("SELECT model_payload FROM game_job WHERE job_id=%s",
                                    (pending["job_id"],)).fetchone()[0]
                assert frozen["review_sources"] == [original] and original in frozen["context_sources"]
                assert frozen["request"]["messages"][-1]["content"][-1] == {"type": "image_ref", "asset_id": attachment}
                assert "此前对这张图片的描述" not in json.dumps(frozen["request"], ensure_ascii=False)
                call(f"{recall_path}/facts/{attached['job_id']}", {"revision":1,"correction":None}, method="PUT")
            finally:
                CHAT_RELEASE.set()
            wait(lambda: any(purpose == "vision" and ident == in_flight["request_id"] and receipt["status"] == "succeeded"
                             for (_, _, purpose, ident), receipt in list(RECEIPTS.items())),
                 "合成上游返回在途视觉结果")
            call(f"{recall_path}/messages",{**review,"request_id":str(uuid4())},expected=409)
            after_remove, _ = recall_chat("再聊聊吧")
            assert "图里有蓝色的纸船" not in after_remove
            cancelled = call(f"jobs/{pending['job_id']}")
            assert cancelled["state"] == "failed" and cancelled["result"]["reason"] == "source_changed"
            assert db.execute("SELECT payload,model_payload FROM game_job WHERE job_id=%s",
                              (pending["job_id"],)).fetchone() == ({"review_attachment_id": attachment}, None)
            assert not db.execute(
                "SELECT 1 FROM game_message WHERE account_id='owner-a' AND role_id=%s AND request_id=%s AND speaker='role'",
                (recall_role, in_flight["request_id"]),
            ).fetchone()
            assert not db.execute(
                """SELECT 1 FROM game_fact WHERE account_id='owner-a' AND role_id=%s AND fact_id=%s
                   UNION ALL
                   SELECT 1 FROM game_memory WHERE account_id='owner-a' AND role_id=%s AND fact_id=%s""",
                (recall_role, pending["job_id"], recall_role, pending["job_id"]),
            ).fetchone()
            print("原图回顾、在途遗忘、回复和派生记忆零写入通过", flush=True)

            event = uuid4()
            with db.transaction():
                cursor, expires = db.execute(
                    """INSERT INTO game_message (account_id, role_id, request_id, speaker, segments, origin)
                       VALUES ('owner-a', %s, %s, 'role', '[{"type":"text","text":"合成提醒"}]', 'contact')
                       RETURNING cursor, floor(extract(epoch from created_at))::bigint+300""",
                    (role, uuid4()),
                ).fetchone()
                revision = db.execute("SELECT grant_revision FROM game_role WHERE role_id=%s", (role,)).fetchone()[0]
                db.execute("""INSERT INTO game_job (job_id, account_id, role_id, kind, request_id, payload, payload_hash,
                              grant_revision, state, finished_at)
                    SELECT %s,'owner-a',%s,'push',%s,payload,sha256(convert_to(payload::text,'UTF8')),%s,'succeeded',now()
                    FROM (SELECT jsonb_build_object('cursor',%s::bigint) AS payload) AS input""", (uuid4(), role, event, revision, cursor))
            scope = dict(account_id="owner-a", role_id=role, grant_revision=revision,
                         message_cursor=cursor, expires_at=expires)
            validation_path = f"http://127.0.0.1:{internal}/internal/game/v1/notification-events/{event}/validate"

            def validate(values, key=NOTICE, uri=validation_path):
                req = Request(uri, data=json.dumps(values).encode(),
                              headers={"Content-Type": "application/json", "X-T2-Game-Service": key})
                with urlopen(req, timeout=4) as response:
                    return json.load(response)["data"]["allowed"]

            for key, uri, status in (
                ("wrong-key", validation_path, 401),
                (KEY, validation_path, 401),
                (NOTICE, validation_path.replace(f":{internal}/", f":{immediate}/"), 404),
            ):
                try:
                    validate(scope, key, uri)
                    raise AssertionError("通知复核须通过私网端口和通知方向密钥")
                except HTTPError as error:
                    assert error.code == status
            assert validate(scope)
            assert validate(scope, PREVIOUS_NOTICE)
            assert not validate({**scope, "account_id": "owner-b"})
            call(f"{path}/messages", {"request_id": str(uuid4()), "text": "已回复通知"}, expected=202)
            assert not validate(scope)

            poison, healthy = uuid4(), uuid4()
            call("roles", {"role_id": str(healthy), "name": "正常调度", "timezone": "Asia/Taipei",
                           "background": True, "profile": {}}, expected=201)
            db.execute("""INSERT INTO game_role (account_id,role_id,name,timezone,profile,background_enabled,next_life_at)
                   VALUES('owner-a',%s,'隔离调度故障','Invalid/Test','{}',true,now()-interval '1 minute')""", (poison,))
            wait(lambda: db.execute("SELECT next_life_at>now()+interval '4 minutes' FROM game_role WHERE role_id=%s",
                                    (poison,)).fetchone() == (True,), "故障角色独立退避")
            wait(lambda: db.execute("SELECT 1 FROM game_job WHERE role_id=%s AND kind='schedule'", (healthy,)).fetchone(),
                 "正常账号继续登记日程")

            diary_role = uuid4()
            diary_path = f"roles/{diary_role}"
            call("roles", {"role_id": str(diary_role), "name": "日记验收", "timezone": "Asia/Taipei",
                           "background": True, "profile": {"identity": "日记验收来源"}}, expected=201)
            previous_day = local_day - timedelta(days=1)
            with db.transaction():
                db.execute("""INSERT INTO game_fact (account_id,role_id,fact_id,kind,local_day,body,created_at)
                    SELECT 'owner-a',%s,gen_random_uuid(),'life',%s,jsonb_build_object('experience','当天活动 '||n),
                           (%s::date + time '08:00' + n * interval '1 minute') AT TIME ZONE 'Asia/Taipei'
                    FROM generate_series(1,30) n""", (diary_role, previous_day, previous_day))
                late = uuid4()
                db.execute("""INSERT INTO game_fact (account_id,role_id,fact_id,kind,local_day,body,created_at)
                    VALUES ('owner-a',%s,%s,'chat',%s,jsonb_build_object('player','23点59分的聊天'),
                           (%s::date + time '23:59') AT TIME ZONE 'Asia/Taipei')""",
                           (diary_role, late, previous_day, previous_day))
                today = uuid4()
                db.execute("""INSERT INTO game_fact (account_id,role_id,fact_id,kind,local_day,body)
                    VALUES ('owner-a',%s,%s,'life',%s,'{"experience":"今天不要提前定稿"}')""",
                           (diary_role, today, local_day))
                db.execute("UPDATE game_role SET next_life_at=now() WHERE role_id=%s", (diary_role,))

            def diary_calls():
                requests = [json.loads(payload["messages"][-1]["content"]) for purpose, payload in REQUESTS
                            if purpose == "diary"]
                return [item for item in requests if item["role"].get("identity") == "日记验收来源"]

            def current_diary():
                return db.execute("SELECT local_day,body,jsonb_array_length(source_versions) FROM game_diary WHERE role_id=%s",
                                  (diary_role,)).fetchone()

            written_day, body, source_count = wait(current_diary, "跨日后发布全天日记", seconds=38)
            assert written_day == previous_day and source_count == 31 and "23点59分的聊天" in body
            assert len(diary_calls()) == 1 and len(diary_calls()[0]["facts"]) == 31
            call(f"{diary_path}/facts/{today}", {"revision": 1, "correction": "今天的更正"}, method="PUT")
            assert db.execute("SELECT count(*) FROM game_job WHERE role_id=%s AND kind='diary' AND payload->>'local_day'=%s",
                              (diary_role, str(local_day))).fetchone()[0] == 0
            call(f"{diary_path}/context", {"enhanced": True}, method="PUT")
            call(f"{diary_path}/facts/{late}", {"revision": 1, "correction": "晚间聊天更正确认"}, method="PUT")
            written_day, body, source_count = wait(current_diary, "增强档复核并重写原日记", seconds=38)
            assert written_day == previous_day and source_count == 31
            assert "复核" in body and "晚间聊天更正确认" in body and "23点59分的聊天" not in body
            assert len(diary_calls()) == 3
            assert [bool(item["task"]["draft"]) for item in diary_calls()] == [False, False, True]
            finished_diaries = db.execute("""SELECT payload,model_payload FROM game_job
                WHERE role_id=%s AND kind='diary' AND state='succeeded'""", (diary_role,)).fetchall()
            assert len(finished_diaries) == 3
            assert all(set(payload) <= {"local_day", "review"} and model is None
                       for payload, model in finished_diaries)
            published = measure("openPublishedDiary", call, f"{diary_path}/timeline")["diaries"]
            assert any(item["day"] == str(previous_day)
                       and "晚间聊天更正确认" in item["body"] for item in published)

            earlier_day = previous_day - timedelta(days=1)
            db.execute("""INSERT INTO game_diary(account_id,role_id,local_day,body,source_versions)
                          VALUES ('owner-a',%s,%s,'不同日期的合成日记','[]')""", (diary_role, earlier_day))
            db.execute("""INSERT INTO game_job(job_id,account_id,role_id,kind,request_id,state,payload,
                                               payload_hash,grant_revision,finished_at)
                          VALUES (gen_random_uuid(),'owner-a',%s,'diary',gen_random_uuid(),'succeeded',
                                  jsonb_build_object('local_day',%s::date),decode(repeat('00',32),'hex'),1,now())""", (diary_role, earlier_day))
            diary_tasks = [row for row in measure("openActivityList", call, "account/activity")["tasks"]
                           if row["kind"] == "diary" and row["role"] == str(diary_role)]
            assert len(diary_tasks) == 4
            assert {row["diary_date"] for row in diary_tasks} == {str(previous_day), str(earlier_day)}
            assert all("payload" not in row for row in diary_tasks)
            for row in diary_tasks:
                month = f"{row['diary_date'][:7]}-01"
                monthly = call(f"{diary_path}/timeline?diary_month={month}")
                expected_day, expected_zone = db.execute(
                    "SELECT (now() AT TIME ZONE timezone)::date,timezone FROM game_role WHERE role_id=%s",
                    (diary_role,),
                ).fetchone()
                assert (monthly["today"], monthly["timezone"]) == (str(expected_day), expected_zone)
                assert monthly["facts"] == []
                items = monthly["diaries"]
                expected_text = "晚间聊天更正确认" if row["diary_date"] == str(previous_day) else "不同日期的合成日记"
                assert any(item["day"] == row["diary_date"] and expected_text in item["body"] for item in items)

            def model_posts_with(text):
                return sum(1 for purpose, payload in REQUESTS if purpose == "chat"
                           and payload["messages"][-1]["content"] == text)

            recoverable = "测试收据已入账但响应丢失"
            recovered = call(f"{recall_path}/messages", {"request_id": str(uuid4()), "text": recoverable}, expected=202)
            wait(lambda: call(f"jobs/{recovered['job_id']}")["state"] == "succeeded", "原收据找回模型回复", seconds=15)
            assert model_posts_with(recoverable) == 1
            same_receipt = next(key for key in RECEIPT_READS
                                if key[1:] == ("owner-a", "chat", recovered["request_id"]))
            assert RECEIPTS[same_receipt]["result"]["usage"] == {"prompt_tokens": 43, "completion_tokens": 13}
            assert db.execute("SELECT payload,model_payload FROM game_job WHERE job_id=%s",
                              (recovered["job_id"],)).fetchone() == ({}, None)
            for text, expected_reads in (("测试权威未知", 0), ("测试核对发现权威未知", 1)):
                terminal = call(f"{recall_path}/messages",
                                {"request_id": str(uuid4()), "text": text}, expected=202)
                wait(lambda: call(f"jobs/{terminal['job_id']}")["state"] == "uncertain",
                     "权威未知结束对账", seconds=15)
                assert model_posts_with(text) == 1
                assert sum(key[-1] == terminal["request_id"] for key in RECEIPT_READS) == expected_reads
                assert db.execute("SELECT reconcile_until,model_payload FROM game_job WHERE job_id=%s",
                                  (terminal["job_id"],)).fetchone() == (None, None)
            missing = "测试收据彻底缺失"
            unknown = call(f"{recall_path}/messages", {"request_id": str(uuid4()), "text": missing}, expected=202)
            wait(lambda: call(f"jobs/{unknown['job_id']}")["state"] == "checking_receipt", "未知调用只进入收据核对")
            later = call(f"{recall_path}/messages", {"request_id": str(uuid4()), "text": "后续聊天仍可进行"}, expected=202)
            wait(lambda: call(f"jobs/{later['job_id']}")["state"] == "succeeded", "收据不明不挡住后续聊天")
            wait(lambda: db.execute("SELECT lease_count FROM game_job WHERE job_id=%s AND state='uncertain'", (unknown["job_id"],)).fetchone() == (2,),
                 "完成第二次领取并且只查收据", seconds=16)
            assert model_posts_with(missing) == 1
            regeneration = {"request_id": str(uuid4())}
            regeneration_path = f"jobs/{unknown['job_id']}/regenerate"
            call(regeneration_path, regeneration, expected=409)
            db.execute("UPDATE game_job SET reconcile_until=now()-interval '1 second' WHERE job_id=%s", (unknown["job_id"],))
            assert call(f"jobs/{unknown['job_id']}")["can_regenerate"]
            call(regeneration_path, regeneration, owner="owner-b", expected=404)
            regenerated = call(regeneration_path, regeneration, expected=202)
            assert call(regeneration_path, regeneration, expected=202) == regenerated
            call(regeneration_path, {"request_id": str(uuid4())}, expected=409)
            wait(lambda: call(f"jobs/{regenerated['job_id']}")["state"] == "succeeded", "玩家选用原消息重新生成")
            assert model_posts_with(missing) == 2
            turns = [message for message in call(f"{recall_path}/messages")["messages"]
                     if message["request_id"] == unknown["request_id"]]
            assert [message["speaker"] for message in turns] == ["player", "role"]
            assert turns[0]["attempt"]["job_id"] == regenerated["job_id"]
            assert db.execute("""SELECT payload,model_payload,octet_length(payload_hash) FROM game_job WHERE job_id=%s""",
                              (regenerated["job_id"],)).fetchone() == ({}, None, 32)
            print("已验证日记输入压缩后仍可读取、原回执用量可查、收据未知只查询，手动重新生成只追加一次调用", flush=True)

            from account_activity_pagination import verify as verify_account_activity
            verify_account_activity(call, db, CANCELLED_AVATARS)
            from message_pagination import verify as verify_message_pagination, verify_large_page
            verify_message_pagination(call, db)
            verify_large_page(call, db)

            history_role = uuid4()
            history_path = f"roles/{history_role}/messages"
            call("roles", {"role_id": str(history_role), "name": "聊天分页", "timezone": "Asia/Taipei", "profile": {}}, expected=201)
            db.execute("""INSERT INTO game_message (account_id,role_id,request_id,speaker,segments)
                SELECT 'owner-a',%s,gen_random_uuid(),'player',jsonb_build_array(jsonb_build_object('type','text','text',n::text,'delay_seconds',0))
                FROM generate_series(1,123) n""", (history_role,))
            def page_text(page):
                return [int(message["segments"][0]["text"]) for message in page["messages"]]
            head = call(history_path)
            assert page_text(head) == list(range(74, 124))
            previous = call(f"{history_path}?before={head['previous_cursor']}")
            earliest = call(f"{history_path}?before={previous['previous_cursor']}")
            assert page_text(previous) == list(range(24, 74)) and page_text(earliest) == list(range(1, 24))
            assert earliest["previous_cursor"] is None
            assert call(f"{history_path}?after={head['next_cursor']}")["messages"] == []
            anchor = call(f"{history_path}?from={previous['messages'][0]['cursor']}")
            assert page_text(anchor) == page_text(previous)

            timeline_path = f"roles/{history_role}/timeline"
            db.execute("""INSERT INTO game_fact(account_id,role_id,fact_id,kind,local_day,body)
                SELECT 'owner-a',%s,gen_random_uuid(),'life',%s::date-(n/12),jsonb_build_object('experience','记录 '||n)
                FROM generate_series(1,48) n""", (history_role, local_day))
            db.execute("""INSERT INTO game_diary(account_id,role_id,local_day,body,source_versions)
                SELECT 'owner-a',%s,%s::date-n,'当天日记 '||n,'[]' FROM generate_series(1,17) n""", (history_role, local_day))
            recent = call(timeline_path)
            assert len(recent["facts"]) == 40 and len(recent["diaries"]) == 14
            old_facts = call(f"{timeline_path}?before_fact={recent['next_fact']}")
            old_diaries = call(f"{timeline_path}?before_diary={recent['next_diary']}")
            assert len(old_facts["facts"]) == 8 and not old_facts["diaries"] and old_facts["next_fact"] is None
            assert len(old_diaries["diaries"]) == 3 and not old_diaries["facts"] and old_diaries["next_diary"] is None
            assert len({item["fact_id"] for item in [*recent["facts"], *old_facts["facts"]]}) == 48
            oldest = old_facts["facts"][-1]
            assert call(f"roles/{history_role}/facts/{oldest['fact_id']}", {"revision":1,"correction": "修订早期记录"}, method="PUT")["revision"] == 2

            def chat_during_revision(related):
                CHAT_STARTED.clear()
                CHAT_RELEASE.clear()
                command = {"request_id": str(uuid4()), "text": "等待事实变更用的消息"}
                receipt = call(f"{recall_path}/messages", command, expected=202)
                assert CHAT_STARTED.wait(12), "聊天输入已冻结并发到平台"
                snapshots = db.execute("SELECT model_payload->'context_sources' FROM game_job WHERE job_id=%s",
                                       (receipt["job_id"],)).fetchone()[0]
                if related:
                    target = snapshots[0]
                else:
                    unrelated = uuid4()
                    db.execute("""INSERT INTO game_fact(account_id,role_id,fact_id,kind,local_day,body)
                        VALUES('owner-a',%s,%s,'life',%s,'{"experience":"与冻结输入无关"}')""",
                               (recall_role, unrelated, local_day))
                    target = {"id": str(unrelated), "revision": 1}
                try:
                    call(f"{recall_path}/facts/{target['id']}", {"revision": target["revision"],
                         "correction": "测试更正内容"}, method="PUT")
                    if related:
                        assert db.execute("SELECT payload,model_payload FROM game_job WHERE job_id=%s",
                                          (receipt["job_id"],)).fetchone() == ({}, None)
                finally:
                    CHAT_RELEASE.set()
                waited = "failed" if related else "succeeded"
                wait(lambda: call(f"jobs/{receipt['job_id']}")["state"] == waited, "仅丢弃采用已失效来源的回复")
                return call(f"jobs/{receipt['job_id']}")

            before_revisions = model_posts_with("等待事实变更用的消息")
            assert chat_during_revision(False)["state"] == "succeeded"
            discarded = chat_during_revision(True)
            assert discarded["result"]["reason"] == "source_changed" and discarded["can_regenerate"]
            assert model_posts_with("等待事实变更用的消息") == before_revisions + 2

            contacts = [uuid4(), uuid4()]
            for number, contact_role in enumerate(contacts, start=1):
                call("roles", {"role_id": str(contact_role), "name": f"联系配额角色 {number}", "timezone": "Pacific/Honolulu",
                    "background": True, "profile": {}}, expected=201)
                db.execute("UPDATE game_role SET next_life_at=now()+interval '1 day' WHERE role_id=%s", (contact_role,))
                call(f"roles/{contact_role}/contact", {"contact_enabled":True,"contact_frequency":"balanced",
                     "quiet_hours_enabled":False,"quiet_start":"23:00","quiet_end":"07:00"}, method="PUT")
                db.execute("""INSERT INTO game_message(account_id,role_id,request_id,speaker,segments,origin)
                    SELECT 'owner-a',%s,gen_random_uuid(),'role','[{"type":"text","text":"此前主动联系"}]','contact'
                    FROM generate_series(1,%s)""", (contact_role, 3-number))

            def invite(contact_role, age_seconds=7200):
                fact_id, job_id = uuid4(), uuid4()
                with db.transaction():
                    db.execute("""INSERT INTO game_fact(account_id,role_id,fact_id,kind,local_day,body)
                        VALUES('owner-a',%s,%s,'life',%s,'{"experience":"今天观察到一株新芽"}')""",
                               (contact_role, fact_id, local_day))
                    db.execute("""INSERT INTO game_job(job_id,account_id,role_id,kind,request_id,payload,payload_hash,grant_revision)
                        SELECT %s,'owner-a',%s,'contact',%s,payload,sha256(convert_to(payload::text,'UTF8')),1
                        FROM (SELECT jsonb_build_object('player_cursor',0,'fact_id',%s::text,'experience','今天观察到一株新芽',
                                    'expires_at',floor(extract(epoch from now()))::bigint+%s::bigint) AS payload) input""",
                        (job_id, contact_role, uuid4(), str(fact_id), age_seconds))
                return job_id

            capped = invite(contacts[0], 43200)
            fourth = invite(contacts[1], 43200)
            wait(lambda: db.execute("SELECT result->>'contact' FROM game_job WHERE job_id=%s", (fourth,)).fetchone() == ("saved",),
                 "另一角色仍可发出当天合计第四条联系")
            assert db.execute("SELECT count(*) FROM game_message WHERE role_id IN (%s,%s) AND origin='contact'",
                              tuple(contacts)).fetchone()[0] == 4
            assert db.execute("SELECT count(*) FROM game_job WHERE job_id=%s AND model_dispatched_at IS NOT NULL", (capped,)).fetchone()[0] == 0
            assert db.execute("SELECT timezone,player_timezone FROM game_role WHERE role_id=%s", (contacts[1],)).fetchone() == ("Pacific/Honolulu", "Asia/Taipei")

            quiet_start, quiet_end = db.execute("""SELECT to_char((now() AT TIME ZONE 'Asia/Taipei')-interval '3 minutes','HH24:MI'),
                to_char((now() AT TIME ZONE 'Asia/Taipei')+interval '9 minutes','HH24:MI')""").fetchone()
            call(f"roles/{contacts[1]}/contact", {"contact_enabled":True,"contact_frequency":"standard",
                  "quiet_hours_enabled":True,"quiet_start":quiet_start,"quiet_end":quiet_end}, method="PUT")
            deferred = invite(contacts[1])
            wait(lambda: db.execute("""SELECT result->>'waiting_for',run_after>now()+interval '1 minute',model_dispatched_at IS NULL
                  FROM game_job WHERE job_id=%s""", (deferred,)).fetchone() == ("quiet_hours", True, True),
                  "玩家时区内免打扰延后且不调用模型")
            call(f"roles/{contacts[1]}/messages", {"request_id":str(uuid4()),"text":"已经回复过了"}, expected=202)
            assert db.execute("SELECT result->>'contact' FROM game_job WHERE job_id=%s", (deferred,)).fetchone() == ("player_replied",)
            stale = invite(contacts[0], -1)
            wait(lambda: db.execute("SELECT state,result->>'contact' FROM game_job WHERE job_id=%s", (stale,)).fetchone() == ("succeeded", "expired"),
                 "过期机会安静收尾")
        def metrics(number, key=None):
            headers = {"X-T2-Game-Service": key} if key else {}
            req = Request(f"http://127.0.0.1:{number}/internal/game/v1/metrics", headers=headers)
            with urlopen(req, timeout=4) as response:
                return json.load(response)["data"]["process"]

        for number, key, expected in ((internal, None, 401), (immediate, NOTICE, 404)):
            try:
                metrics(number, key)
                raise AssertionError("指标只能在内部监听以通知方向的有效密钥读取")
            except HTTPError as error:
                assert error.code == expected
        stats = metrics(internal, NOTICE)
        assert stats["http"]["samples"] > 5 and stats["response_bytes"] > 0
        assert stats["queue"]["samples"] > 2 and stats["execution"]["samples"] > 2
        assert stats["first_bubble_saved"]["samples"] > 0
        assert stats["upstream_request_bytes"] > 0 and stats["model"]["samples"] > 0
        assert stats["model_input_tokens"] == 43 * stats["model_usage_samples"] > 0
        assert stats["model_output_tokens"] == 13 * stats["model_usage_samples"] > 0
        assert metrics(background, NOTICE)["model"]["samples"] > 0
        stop_role = str(uuid4())
        call("roles", {"role_id": stop_role, "name": "停机验收角色", "timezone": "Asia/Taipei", "profile": {}},
             expected=201)
        stop_path = f"roles/{stop_role}"
        held_text = "验证停机保留原次收据"
        held_job = call(f"{stop_path}/messages", {"request_id": str(uuid4()), "text": held_text}, expected=202)["job_id"]
        assert STOP_MODEL_STARTED.wait(8), "模型请求已派发后再终止进程"
        stopped_at = time.monotonic()
        chat_service.terminate()
        assert chat_service.wait(13) == 0
        assert time.monotonic() - stopped_at < 12
        with psycopg.connect(DSN, autocommit=True) as db:
            assert db.execute(
                "SELECT state,lease_id,model_dispatched_at IS NOT NULL FROM game_job WHERE job_id=%s",
                (held_job,),
            ).fetchone() == ("queued", None, True), "停机释放本进程租约，保留原派发标记"
        STOP_MODEL_RELEASE.set()
        start("immediate", immediate)
        wait(lambda: ready(immediate), "即时进程再次就绪")
        wait(lambda: call(f"jobs/{held_job}")["state"] == "succeeded", "重启认领并从原收据恢复")
        assert sum(purpose == "chat" and payload["messages"][-1]["content"] == held_text
                   for purpose, payload in REQUESTS) == 1
        interest_role = str(uuid4())
        call("roles", {"role_id":interest_role,"name":"兴趣接续验收角色","timezone":"Asia/Taipei",
             "profile":{"identity":"兴趣接续验收","interest_enabled":True,"interest":"画画"}}, expected=201)
        next_life = uuid4()
        with psycopg.connect(DSN, autocommit=True) as db:
            with db.transaction():
                local_day = db.execute("SELECT (now() AT TIME ZONE 'Asia/Taipei')::date").fetchone()[0]
                db.execute("""INSERT INTO game_fact (account_id,role_id,fact_id,kind,local_day,body,life_slot_start)
                    VALUES ('owner-a',%s,%s,'life',%s,%s::jsonb,'01:00')""", (interest_role, uuid4(), local_day,
                    json.dumps({"experience":"今天已画好一张草图","interest":"画画","interest_progress":{
                        "number":1,"status":"active","result":"打好草稿","review":"需要晾干","next_step":"挂起画纸"
                    }}, ensure_ascii=False)))
                db.execute("UPDATE game_role SET background_enabled=true,next_life_at=now()+interval '1 day' WHERE role_id=%s", (interest_role,))
                db.execute("""INSERT INTO game_job(job_id,account_id,role_id,kind,request_id,payload,payload_hash,grant_revision)
                    SELECT %s,'owner-a',%s,'life',%s,payload,sha256(convert_to(payload::text,'UTF8')),1
                    FROM (SELECT %s::jsonb AS payload) input""", (next_life,interest_role,uuid4(),json.dumps({
                        "local_day":str(local_day),"block":{"start":"01:01"},"interest":"画画"
                    },ensure_ascii=False)))
            wait(lambda: db.execute("SELECT state FROM game_job WHERE job_id=%s", (next_life,)).fetchone() == ("succeeded",),
                 "从已提交的兴趣阶段接续并完成")
            completed = call(f"roles/{interest_role}/timeline")["facts"][0]["body"]["interest_progress"]
            assert completed == {"number":2,"status":"completed","result":"挂好画纸","review":"画面已稳定","next_step":None}
        # Exercise the shared role through normal API reads and the actual scheduler.
        # Only this fixture's role zone changes; the database and worker clocks remain real.
        def fixture_zone(offset):
            return "Etc/UTC" if not offset else f"Etc/GMT{-offset:+d}"

        evening_text = "晚间约定把灯笼放在北窗下编号824"
        corrected_text = "灯笼放在南窗下编号925"
        with psycopg.connect(DSN, autocommit=True) as db:
            hour = db.execute("SELECT date_part('hour', now() AT TIME ZONE 'UTC')::int").fetchone()[0]
            offset = (22 - hour + 12) % 24 - 12
            db.execute("UPDATE game_role SET timezone=%s WHERE account_id=%s AND role_id=%s",
                       (fixture_zone(offset), retry_owner, retry_role))
            evening = call(f"{retry_path}/plans", owner=retry_owner)["today"]
            tomorrow = str(date.fromisoformat(evening) + timedelta(days=1))
            call(f"{retry_path}/plans?day={tomorrow}", owner=retry_owner, expected=404)
            grant = {"revision": 2, "enabled": True, "background": True}
            with ThreadPoolExecutor(max_workers=2) as executor:
                activations = list(executor.map(lambda _: call(f"{retry_path}/grant", grant, method="PUT", owner=retry_owner),range(2)))
            assert activations[0] == activations[1]
            head = call("account/snapshot", owner=retry_owner)
            assert head["roles"][0]["background_enabled"] is True
            post = {"request_id": str(uuid4()), "text": evening_text}
            with ThreadPoolExecutor(max_workers=2) as executor:
                accepts = list(executor.map(lambda _: call(f"{retry_path}/messages", post, owner=retry_owner, expected=202),range(2)))
            assert accepts[0] == accepts[1]
            chat_job = accepts[0]["job_id"]
            wait(lambda: call(f"jobs/{chat_job}", owner=retry_owner)["state"] == "succeeded", "共享晚间会话已完成")
            wait(lambda: db.execute("SELECT count(*) FROM game_memory WHERE account_id=%s AND role_id=%s AND fact_id=%s",
                                  (retry_owner,retry_role,chat_job)).fetchone()==(1,), "共享记忆只整理一次")
            wait(lambda: bool(call(f"{retry_path}/plans", owner=retry_owner)["blocks"]), "共享当日计划已发布")
            timeline = call(f"{retry_path}/timeline", owner=retry_owner)
            fact = next(fact for fact in timeline["facts"] if fact["fact_id"] == chat_job)
            assert fact["body"]["player"]==evening_text and fact["day"]==evening
            def read_role_revision():
                changes = call(f"account/changes?after={head['position']}", owner=retry_owner)["changes"]
                # 一次查询中，这个角色的每条变更都引用同一个当前角色快照。
                revisions = {change["role"]["timeline_version"] for change in changes
                             if change["kind"] == "role" and change["role_id"] == retry_role}
                assert len(revisions) == 1, revisions
                return revisions.pop()

            # 后台日程可能恰好在两个 HTTP 读取之间提交。用两次时间线读取夹住变更查询。
            published = read_role_revision()
            assert timeline["revision"] <= published <= call(f"{retry_path}/timeline", owner=retry_owner)["revision"]
            replace = {"revision": fact["revision"], "correction": corrected_text}
            path = f"{retry_path}/facts/{chat_job}"
            call(path, replace, method="PUT", owner="owner-b", expected=404)
            changed = call(path, replace, method="PUT", owner=retry_owner)
            call(path, replace, method="PUT", owner=retry_owner, expected=409)
            assert changed["revision"] == fact["revision"]+1
            # 确定性地插入一次更正，再用原游标读取，角色版本必须前进。
            after_correction = read_role_revision()
            assert published < after_correction <= call(f"{retry_path}/timeline", owner=retry_owner)["revision"]
            follow = {"request_id": str(uuid4()), "text": "请重复和灯笼有关的近期事实"}
            follow_job = call(f"{retry_path}/messages", follow, owner=retry_owner, expected=202)["job_id"]
            wait(lambda: call(f"jobs/{follow_job}", owner=retry_owner)["state"] == "succeeded", "修订后一轮共享聊天")
            prompt = next(payload for purpose,payload in REQUESTS if purpose=="chat" and payload["messages"][-1]["content"]==follow["text"])
            assert corrected_text in json.dumps(prompt,ensure_ascii=False)
            assert evening_text not in json.dumps(prompt,ensure_ascii=False)
            assert not any(item["day"] == evening for item in call(f"{retry_path}/timeline", owner=retry_owner)["diaries"])
            db.execute("UPDATE game_role SET timezone=%s,next_life_at=now() WHERE account_id=%s AND role_id=%s",
                       (fixture_zone(offset+3), retry_owner, retry_role))
            wait(lambda: any(item["day"]==evening for item in call(f"{retry_path}/timeline", owner=retry_owner)["diaries"]),
                 "角色跨天后共享日记才公开")
            month = evening[:7]+"-01"
            month_diaries=call(f"{retry_path}/timeline?diary_month={month}",owner=retry_owner)["diaries"]
            assert sum(item["day"]==evening for item in month_diaries)==1
            assert db.execute("""SELECT count(*) FROM game_job WHERE account_id=%s AND role_id=%s
                                  AND kind='diary' AND payload->>'local_day'=%s AND state='succeeded'""",
                              (retry_owner,retry_role,evening)).fetchone()==(1,)
            assert any(purpose=="diary" and corrected_text in json.dumps(payload,ensure_ascii=False)
                       for purpose,payload in REQUESTS)
            call(path, {"revision":changed["revision"],"correction":None}, method="PUT", owner=retry_owner)
            assert not any(item["fact_id"]==chat_job for item in call(f"{retry_path}/timeline",owner=retry_owner)["facts"])
            final = {"request_id":str(uuid4()),"text":"继续聊灯笼这件事"}
            final_job=call(f"{retry_path}/messages",final,owner=retry_owner,expected=202)["job_id"]
            wait(lambda: call(f"jobs/{final_job}",owner=retry_owner)["state"]=="succeeded","遗忘后的一轮共享聊天")
            prompt = next(payload for purpose,payload in REQUESTS if purpose=="chat" and payload["messages"][-1]["content"]==final["text"])
            assert corrected_text not in json.dumps(prompt,ensure_ascii=False)
        with psycopg.connect(DSN, autocommit=True) as db:
            for change in ("mode", "rebuild"):
                owner = f"vector-race-{change}"
                role = str(uuid4())
                path = f"roles/{role}"
                call("roles", {"role_id":role, "name":"检索竞态", "timezone":"UTC",
                               "background":False, "profile":{}}, owner=owner, expected=201)
                db.execute("""INSERT INTO game_fact(account_id,role_id,fact_id,kind,local_day,body)
                    VALUES (%s,%s,%s,'life',(now() AT TIME ZONE 'UTC')::date,'{"content":"约在书店见面"}')""",
                           (owner, role, uuid4()))
                call("account/recall-mode", {"mode":"semantic"}, method="PUT", owner=owner)
                VECTOR_STARTED.clear()
                VECTOR_RELEASE.clear()
                msg = {"request_id":str(uuid4()), "text":f"等待读取旧版记忆 {change}"}
                job = call(f"{path}/messages", msg, owner=owner, expected=202)
                try:
                    assert VECTOR_STARTED.wait(6), "测试上游应收到当前版本的记忆"
                    if change == "mode":
                        call("account/recall-mode", {"mode":"full_text"}, method="PUT", owner=owner)
                    else:
                        call(f"{path}/recall-rebuild", method="POST", owner=owner)
                finally:
                    VECTOR_RELEASE.set()
                wait(lambda: call(f"jobs/{job['job_id']}", owner=owner)["state"]
                     in ("succeeded", "failed", "cancelled"), "旧版本的回合结束")
                assert db.execute("SELECT count(*) FROM game_recall_vector WHERE account_id=%s AND role_id=%s",
                                  (owner, role)).fetchone() == (0,)
                same = call(f"{path}/messages", msg, owner=owner, expected=202)
                assert same["job_id"] == job["job_id"]
                expected_id = str(uuid5(UUID(job["request_id"]), "context-embedding"))
                assert [key[3] for key in RECEIPTS if key[1:3] == (owner, "recall_chat")] == [expected_id]
        print("共享角色后台授权、名册变化、日程、记忆更正与遗忘、次日日记通过")
        print("线上创建、跨账号隔离、同号重放、游标续读、分段回复、离线兴趣、迟到联系取消、记忆遗忘、上下文档位和后台重启验证通过")
    finally:
        CONTACT_RELEASE.set()
        CHAT_RELEASE.set()
        STOP_MODEL_RELEASE.set()
        VECTOR_RELEASE.set()
        for process in processes:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
        test_platform.shutdown()


if __name__ == "__main__":
    main()
