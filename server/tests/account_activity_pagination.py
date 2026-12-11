"""Account activity pagination against the real HTTP handler and a disposable PostgreSQL."""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
from pathlib import Path
from statistics import median
import subprocess
import sys
from threading import Thread
from time import perf_counter_ns
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from uuid import NAMESPACE_URL, UUID, uuid5

import psycopg
from psycopg.types.json import Jsonb


PATH = "account/activity"
OWN = UUID(int=2)
OTHER = UUID(int=3)
BASE = datetime(2026, 1, 1, tzinfo=timezone.utc)
INDEXES = {
    "game_device_task_activity_key",
    "game_shared_avatar_activity_key",
    "game_job_activity_key",
}
INSERTS = (
    """INSERT INTO game_device_task(account_id,device_scope,source_key,kind,metadata)
       VALUES (%s,%s,%s,%s,%s)""",
    """INSERT INTO game_shared_avatar(account_id,role_id,request_id,media_revision,
       profile_revision,grant_revision,prompt,state,detail,created_at,finished_at)
       VALUES (%s,%s,%s,1,1,1,'synthetic',%s,%s,%s,%s)""",
    """INSERT INTO game_job(account_id,role_id,job_id,request_id,turn_request_id,kind,
       payload,payload_hash,grant_revision,state,created_at,finished_at)
       VALUES (%s,%s,%s,%s,%s,%s,%s,decode(repeat('00',32),'hex'),1,%s,%s,%s)""",
)


def timestamp(value):
    return int(value.timestamp()) * 1000 if value else None


def fixture(owner, counts, offset=0):
    avatars, devices, jobs = counts
    role = uuid5(NAMESPACE_URL, owner)
    rows = ([], [], [])
    items = {}
    receipts = {}
    for scope, count in ((OWN, max(1, devices)), (OTHER, devices)):
        for i in range(offset + 1, offset + count + 1):
            key = f"{i:064x}"
            data = dict(kind="workshop", state="working", role=str(role), progress=i % 101,
                        created_ms=i, finished_ms=None, source_key=key)
            rows[0].append((owner, scope, key, "workshop", Jsonb(data)))
            items[f"device:{scope}:{key}"] = data
    for i in range(offset + 1, offset + avatars + 1):
        request = UUID(int=i)
        state = ("cancelled", "pending" if i == 1 else "failed", "succeeded")[i % 3]
        created = BASE - timedelta(seconds=i)
        detail = "provider_error" if state == "failed" else None
        finished = BASE if state in ("failed", "succeeded") else None
        rows[1].append((owner, role, request, state, detail, created, finished))
        data = dict(kind="avatar", role=str(role), id=request.hex,
                    state="queued" if state == "pending" else state, detail=detail or state,
                    created_ms=timestamp(created), finished_ms=timestamp(finished))
        if state == "cancelled" and i % 2 == 0:
            receipts[(str(role), request.hex)] = timestamp(BASE)
            data.update(dispatch="not_sent", fee="0", detail="cancel_unsent",
                        finished_ms=timestamp(BASE))
        items[f"avatar:{request}"] = data
    # A few excluded pushes ensure the count of stored jobs differs from the visible count.
    for n in range(jobs + max(1, jobs // 4)):
        i = offset + n + 1
        kind = ("diary", "chat", "memory", "schedule", "life", "contact")[n % 6] if n < jobs else "push"
        ident = uuid5(role, f"job-{i}")
        payload = {"local_day": "2026-01-01", "private": "excluded"}
        state = "uncertain" if kind != "push" and n % 2 else "succeeded"
        created = BASE - timedelta(seconds=i)
        rows[2].append((owner, role, ident, ident, ident if kind == "chat" else None,
                        kind, Jsonb(payload), state, created, BASE))
        if kind != "push":
            items[f"game:{ident}"] = dict(
                kind={"chat": "chat_reply", "memory": "embedding"}.get(kind, kind),
                role=str(role), id=str(ident), diary_date=payload["local_day"] if kind == "diary" else None,
                state="failed" if state == "uncertain" else state, detail=state,
                created_ms=timestamp(created), finished_ms=timestamp(BASE))
    return role, rows, items, receipts


def insert_rows(db, rows):
    with db.cursor() as cursor:
        for statement, args in zip(INSERTS, rows):
            cursor.executemany(statement, args)


def seed(db, owner, counts, cancelled_avatars):
    role, rows, items, receipts = fixture(owner, counts)
    with db.transaction():
        db.execute("""INSERT INTO game_role(account_id,role_id,name,timezone,profile)
                    VALUES (%s,%s,'Synthetic activity','UTC','{}')""", (owner, role))
        insert_rows(db, rows)
    cancelled_avatars.update(receipts)
    return items


def visible(items, device):
    prefix = f"device:{device}:" if device is not None else None
    return [dict(items[key], key=key) for key in sorted(items)
            if prefix is None or not key.startswith(prefix)]


def path_for(device, after):
    params = {}
    if device is not None:
        params["device_scope"] = str(device)
    if after is not None:
        params["after"] = after
    return PATH + ("?" + urlencode(params) if params else "")


def page_at(call, owner, device, after, eligible):
    result = call(path_for(device, after), owner=owner)
    page = [item for item in eligible if after is None or item["key"] > after][:101]
    expected = {"tasks": page[:100], "next": page[99]["key"] if len(page) == 101 else None}
    assert result == expected, (owner, device, after, result, expected)
    return result


def traverse(call, owner, items, device=OWN):
    eligible = visible(items, device)
    seen = []
    cursor = None
    while True:
        result = page_at(call, owner, device, cursor, eligible)
        seen.extend(result["tasks"])
        cursor = result["next"]
        if cursor is None:
            break
    assert seen == eligible
    assert len({item["key"] for item in seen}) == len(seen)
    if seen:
        assert page_at(call, owner, device, seen[-1]["key"], eligible) == {"tasks": [], "next": None}
    return seen


def verify(call, db, cancelled_avatars):
    for counts in [(0, 0, 0), (33, 33, 33), (33, 34, 33), (33, 34, 34), (96, 101, 6)]:
        owner = "activity-page-" + "-".join(map(str, counts))
        items = seed(db, owner, counts, cancelled_avatars)
        assert len(traverse(call, owner, items)) == sum(counts)
        if sum(counts) == 203:
            traverse(call, owner, items, OTHER)
            traverse(call, owner, items, None)
            eligible = visible(items, OWN)
            # Existing cursors are opaque text. A valid request need not name a stored row.
            for after in ("", "avatar:", "device:", "game:", "device:中", "z", "x" * 128):
                page_at(call, owner, OWN, after, eligible)
            call(path_for(OWN, "界" * 43), owner=owner, expected=400)
            assert traverse(call, owner + "-stranger", {}) == []
    print("Account activity: 0/99/100/101/203, three sources, opaque cursors, "
          "last page, metadata, receipts, device/account isolation passed.", flush=True)


@contextmanager
def running(flow, binary, platform):
    listen = flow.port()
    env = dict(
        T2_GAME_DATABASE_URL=flow.DSN, T2_GAME_AUTHORITY_KEY=flow.KEY,
        T2_GAME_ACCOUNT_PURGE_KEY=flow.PURGE_KEY, T2_GAME_NOTICE_KEY=flow.NOTICE,
        T2_GAME_PLATFORM_ORIGIN=f"http://127.0.0.1:{platform.server_port}",
        T2_GAME_LISTEN=f"127.0.0.1:{listen}", T2_GAME_INTERNAL_LISTEN=f"127.0.0.1:{flow.port()}",
    )
    for _ in range(2):
        subprocess.run([binary, "initialize"], env=env, check=True)

    def read(path, owner):
        request = Request(f"http://127.0.0.1:{listen}/api/game/v1/{path}",
                          headers={"Authorization": f"Bearer {owner}"})
        with urlopen(request, timeout=5) as response:
            return json.load(response)["data"]

    def ready():
        try:
            with urlopen(f"http://127.0.0.1:{listen}/api/game/v1/ready", timeout=1) as response:
                return response.status == 200
        except OSError:
            return False

    child = subprocess.Popen([binary, "immediate"], env=env)
    try:
        flow.wait(lambda: child.poll() is None and ready(), "activity service startup")
        yield read
    finally:
        child.terminate()
        try:
            child.wait(timeout=10)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()


def measurements(call, owner, items):
    eligible = visible(items, OWN)
    keys = [item["key"] for item in eligible]
    positions = {"first": None, "last": keys[-min(100, len(keys)) - 1] if len(keys) > 100 else None}
    for source in ("avatar:", "device:"):
        block = [key for key in keys if key.startswith(source)]
        positions[f"cross_{source[:-1]}"] = block[-2] if len(block) > 1 else block[0]
    timing = {}
    for label, after in positions.items():
        expected = page_at(call, owner, OWN, after, eligible)
        samples = []
        for _ in range(15):
            start = perf_counter_ns()
            actual = call(path_for(OWN, after), owner)
            samples.append((perf_counter_ns() - start) / 1_000_000)
            assert actual == expected
        timing[label] = {"median_ms": median(samples), "samples_ms": samples}
    return timing


def index_sizes(db):
    return {name: {"bytes": size, "unique": unique} for name, size, unique in db.execute(
        """SELECT c.relname, pg_relation_size(c.oid), i.indisunique
           FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
           WHERE i.indrelid IN ('game_device_task'::regclass,
               'game_shared_avatar'::regclass,'game_job'::regclass) ORDER BY c.relname"""
    )}


def write_cost(db, owner):
    _, (devices, avatars, jobs), _, _ = fixture(owner, (64, 64, 64), offset=100_000)
    rows = (devices[64:], avatars, jobs[:64])
    samples = []
    for _ in range(8):
        with db.transaction(force_rollback=True):
            start = perf_counter_ns()
            insert_rows(db, rows)
            samples.append((perf_counter_ns() - start) / 1_000_000)
    return {"rows": sum(map(len, rows)), "batch_ms": samples[1:], "median_ms": median(samples[1:])}


def compare(baseline):
    import online_flow as flow

    if baseline == flow.BINARY.resolve():
        raise ValueError("baseline and candidate binaries must come from distinct builds")
    with flow.ThreadingHTTPServer(("127.0.0.1", 0), flow.Platform) as platform:
        Thread(target=platform.serve_forever, daemon=True).start()
        try:
            with psycopg.connect(flow.DSN, autocommit=True) as db:
                assert db.execute("SELECT to_regclass('game_schema') IS NULL").fetchone()[0]
                workloads = {}
                results = {}
                before = {}
                for label, binary in (("baseline", baseline), ("candidate", flow.BINARY)):
                    with running(flow, binary, platform) as call:
                        if label == "baseline":
                            for name, counts in (("small", (2, 2, 2)), ("large", (2000, 2000, 1600))):
                                owner = "activity-profile-" + name
                                workloads[owner] = seed(db, owner, counts, flow.CANCELLED_AVATARS)
                        db.execute("ANALYZE")
                        sizes = index_sizes(db)
                        assert INDEXES.intersection(sizes) == (INDEXES if label == "candidate" else set())
                        assert sizes["game_shared_avatar_request_per_account"]["unique"]
                        assert all(not sizes[index]["unique"] for index in INDEXES.intersection(sizes))
                        results[label] = {"indexes": sizes, "workloads": {}}
                        for owner, items in workloads.items():
                            actual = traverse(call, owner, items)
                            if label == "baseline":
                                before[owner] = actual
                            else:
                                assert actual == before[owner]
                            results[label]["workloads"][owner] = {
                                "visible": len(actual),
                                "full_metadata_sha256": sha256(json.dumps(actual, sort_keys=True).encode()).hexdigest(),
                                "http_pages": measurements(call, owner, items),
                                "writes": write_cost(db, owner),
                            }
                        # Prior rollback samples must not increase the candidate's live data.
                        db.execute("VACUUM (ANALYZE) game_device_task, game_shared_avatar, game_job")
                print(json.dumps(results, indent=2))
        finally:
            platform.shutdown()


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("usage: account_activity_pagination.py BASELINE_BINARY")
    compare(Path(sys.argv[1]).resolve(strict=True))
