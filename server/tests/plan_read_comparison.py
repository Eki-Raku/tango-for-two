"""用同一套已发布月历与日程，对照两版游戏服务的实际 HTTP 回执。"""
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from statistics import median
import sys
from threading import Event, Thread
from time import perf_counter_ns
from urllib.error import HTTPError
from urllib.parse import urlencode
from uuid import UUID, uuid4

import psycopg
from psycopg.types.json import Jsonb

import online_flow as flow
from account_activity_pagination import running


def snapshot(read, path, account):
    try:
        value = read(path, account)
    except HTTPError as exc:
        return exc.code, exc.read().decode()
    local_time = value.pop("local_time")
    assert local_time.startswith(value["today"] + "T")
    return 200, value


def seed(db, owner, role):
    db.execute("""INSERT INTO game_role(account_id,role_id,name,timezone,profile)
        VALUES (%s,%s,'Synthetic calendar','UTC','{}')""", (owner, role))
    today = db.execute("SELECT (now() AT TIME ZONE 'UTC')::date").fetchone()[0]
    prior = today.replace(day=1) - timedelta(days=1)
    for day in (today, prior):
        label = day.strftime("%Y-%m")
        db.execute("INSERT INTO game_plan VALUES (%s,%s,%s,%s)",
                   (owner, role, day, Jsonb([day.isoformat()])))
        for sequence, entries in enumerate((None, label, "later"), 1):
            result = {} if entries is None else {"entries": [entries]}
            db.execute("""INSERT INTO game_job(job_id,account_id,role_id,kind,request_id,payload,
                payload_hash,grant_revision,state,finished_at,result)
                VALUES (%s,%s,%s,'schedule',%s,%s,%s,1,'succeeded','2020-01-01 UTC',%s)""",
                       (UUID(int=day.toordinal()*10+sequence), owner, role, uuid4(),
                        Jsonb({"month": f"{label}-01"}), bytes(32), Jsonb(result)))
    return today, prior


def verify_snapshot(read, db, owner, role, day):
    # 一个事务同时发布修订、月历与日程。并发读取只允许看到完整的一版。
    path = f"roles/{role}/plans"
    job = UUID(int=day.toordinal()*10+2)
    half_published, resume = Event(), Event()

    def publish(version):
        with db.transaction():
            db.execute("""INSERT INTO game_timeline_version VALUES (%s,%s,%s)
                ON CONFLICT (account_id,role_id) DO UPDATE SET version=EXCLUDED.version""",
                       (owner, role, version))
            db.execute("UPDATE game_job SET result=%s WHERE job_id=%s", (Jsonb({"entries": [version]}), job))
            if version == 2:
                half_published.set()
                assert resume.wait(10), "读者没有核对上个完整修订"
            db.execute("UPDATE game_plan SET blocks=%s WHERE account_id=%s AND role_id=%s AND local_day=%s",
                       (Jsonb([version]), owner, role, day))

    def check():
        value = read(path, owner)
        assert value["entries"] == value["blocks"] == [value["revision"]], value
        return value["revision"]

    publish(1)
    assert check() == 1
    with ThreadPoolExecutor(max_workers=1) as pool:
        def publish_all():
            for version in range(2, 81):
                publish(version)
        writer = pool.submit(publish_all)
        try:
            assert half_published.wait(10)
            assert check() == 1
        finally:
            resume.set()
        for _ in range(60):
            check()
        writer.result()
    assert check() == 80
    # 第二个服务读取同一份种子资料。
    with db.transaction():
        db.execute("DELETE FROM game_timeline_version WHERE account_id=%s AND role_id=%s", (owner, role))
        db.execute("UPDATE game_job SET result=%s WHERE job_id=%s", (Jsonb({"entries": [str(day)[:7]]}), job))
        db.execute("UPDATE game_plan SET blocks=%s WHERE account_id=%s AND role_id=%s AND local_day=%s",
                   (Jsonb([str(day)]), owner, role, day))


def main():
    baseline = Path(sys.argv[1]).resolve()
    assert baseline.is_file() and baseline != flow.BINARY.resolve()
    owner, role = "plan-compare", uuid4()
    with flow.ThreadingHTTPServer(("127.0.0.1", 0), flow.Platform) as platform:
        Thread(target=platform.serve_forever, daemon=True).start()
        try:
            with psycopg.connect(flow.DSN, autocommit=True) as db:
                assert db.execute("SELECT to_regclass('game_schema') IS NULL").fetchone()[0]
                expected = {}
                for name, binary in (("baseline", baseline), ("candidate", flow.BINARY)):
                    with running(flow, binary, platform) as read:
                        if name == "baseline":
                            today, prior = seed(db, owner, role)
                        path = f"roles/{role}/plans"
                        requests = [(owner, path)]
                        months = (None, str(today)[:7], str(prior)[:7], "2099-12", "2024-2", "00%bad", "2000-01")
                        days = (None, str(today), str(prior), str(today + timedelta(days=1)),
                                "0000-01-01", "-009999-01-01")
                        for account in (owner, "empty-account"):
                            for month in months:
                                for day in days:
                                    params = {k: v for k, v in (("month", month), ("day", day)) if v}
                                    requests.append((account, path + "?" + urlencode(params)))
                        seen = {(a, p): snapshot(read, p, a) for a, p in requests}
                        for day in (today, prior):
                            key = path + "?" + urlencode({"month": str(day)[:7], "day": str(day)})
                            status, value = seen[owner, key]
                            assert status == 200 and value["blocks"] == [str(day)] and value["entries"] == [str(day)[:7]]
                        if name == "baseline":
                            expected = seen
                        else:
                            diff = [(k, expected[k], v) for k, v in seen.items() if v != expected[k]]
                            assert not diff, diff[:5]
                        samples = []
                        for _ in range(31):
                            start = perf_counter_ns()
                            assert snapshot(read, path, owner)[0] == 200
                            samples.append((perf_counter_ns() - start) / 1e6)
                        verify_snapshot(read, db, owner, role, today)
                        print(name, len(seen), "responses, median default read (ms)", round(median(samples), 3), flush=True)
        finally:
            platform.shutdown()


if __name__ == "__main__":
    main()
