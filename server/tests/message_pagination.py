"""共享聊天分页的独立参考模型；仅连接约定的隔离测试库。"""
import json
import os
import statistics
import subprocess
import threading
import time
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from uuid import uuid4

import psycopg


def verify(call, db):
    owner = "messages-properties"
    for count in (0, 1, 49, 50, 51, 99, 100, 101):
        role, noise = uuid4(), uuid4()
        path = f"roles/{role}/messages"
        for identity, target in ((owner, role), (owner, noise), ("messages-other", role)):
            call("roles", {"role_id": str(target), "name": "分页性质", "timezone": "Asia/Taipei", "profile": {}},
                 owner=identity, expected=201)
        cursors = []
        for n in range(count):
            # 全局序号包含别的角色和账号，不能把它当作该会话内的连续序号。
            for identity, target in ((owner, noise), ("messages-other", role), (owner, role)):
                row = db.execute("""INSERT INTO game_message(account_id,role_id,request_id,speaker,segments)
                    VALUES (%s,%s,%s,'player',jsonb_build_array(jsonb_build_object('type','text','text',%s::text)))
                    RETURNING cursor""", (identity, target, uuid4(), str(n))).fetchone()
                if (identity, target) == (owner, role):
                    cursors.append(row[0])

        def check(query=""):
            mode, _, value = query.partition("=")
            boundary = int(value) if value else 0
            forward = mode in ("after", "from")
            eligible = [c for c in cursors if (c > boundary if mode == "after" else
                         c >= boundary if mode == "from" else c < boundary if mode == "before" else True)]
            expected = eligible[:50] if forward else eligible[-50:]
            earlier = (any(c < boundary for c in cursors) if mode == "from" else
                       not forward and len(eligible) > 50)
            result = call(path + ("?" + query if query else ""), owner=owner)
            actual = [row["cursor"] for row in result["messages"]]
            assert actual == expected, (count, query, actual, expected)
            assert result["next_cursor"] == (expected[-1] if expected else boundary if mode == "after" else 0)
            assert result["previous_cursor"] == (expected[0] if expected and earlier else None)
            assert [int(row["segments"][0]["text"]) for row in result["messages"]] == [cursors.index(c) for c in expected]
            return result

        check()
        for boundary in {1, 2**63 - 1, *cursors, *(c-1 for c in cursors)}:
            for mode in ("after", "before", "from"):
                check(f"{mode}={boundary}")
        check("after=0")
        # 沿返回游标来回取页必须精确覆盖原会话，不能漏页或重复。
        seen, page = [], check()
        while True:
            seen = [row["cursor"] for row in page["messages"]] + seen
            if page["previous_cursor"] is None:
                break
            page = check(f"before={page['previous_cursor']}")
        assert seen == cursors
        seen, boundary = [], 0
        while True:
            page = check(f"after={boundary}")
            if not page["messages"]:
                break
            seen.extend(row["cursor"] for row in page["messages"])
            boundary = page["next_cursor"]
        assert seen == cursors
        for query in ("after=-1", "before=0", "from=0", "from=-9223372036854775808", "after=0&before=1", "after=0&from=1"):
            call(path + "?" + query, owner=owner, expected=400)
            call(path + "?" + query, owner="messages-stranger", expected=404)
        call(path, owner="messages-stranger", expected=404)
        db.execute("UPDATE game_role SET archived_at=now() WHERE account_id=%s AND role_id=%s", (owner, role))
        check()  # 归档不等于永久删除，历史仍可读。
        db.execute("DELETE FROM game_role WHERE account_id=%s AND role_id=%s", (owner, role))
        call(path, owner=owner, expected=404)
        call(path + "?from=0", owner=owner, expected=404)
    print("聊天分页参考模型：0/1/49/50/51/99/100/101、交错全局游标、双向遍历、账号隔离、归档与删除通过", flush=True)


def verify_large_page(call, db):
    owner = "messages-properties"
    role = uuid4()
    call("roles", {"role_id": str(role), "name": "分页计量", "timezone": "Asia/Taipei", "profile": {}}, owner=owner, expected=201)
    db.execute("""INSERT INTO game_message(account_id,role_id,request_id,speaker,segments)
        SELECT %s,%s,gen_random_uuid(),'player','[]'::jsonb FROM generate_series(1,10001)""", (owner, role))
    first = db.execute("SELECT min(cursor) FROM game_message WHERE account_id=%s AND role_id=%s", (owner, role)).fetchone()[0]
    path = f"roles/{role}/messages"
    assert len(call(path, owner=owner)["messages"]) == 50
    # PostgreSQL 对聊天表的排他锁会让任何历史读取等到解锁。
    with db.transaction():
        db.execute("LOCK TABLE game_message IN ACCESS EXCLUSIVE MODE")
        for query in ("?after=-1", f"?after=0&from={first + 5000}", "?before=0"):
            call(path + query, owner=owner, expected=400)
            call(path + query, owner="messages-stranger", expected=404)
    print("万条历史锁住时，非法游标只检查角色归属", flush=True)
    return path, first + 5000


def main():
    # 复用完整线上流程的合成身份服务；不启动模型 worker。
    import online_flow as flow
    platform = flow.ThreadingHTTPServer(("127.0.0.1", 0), flow.Platform)
    threading.Thread(target=platform.serve_forever, daemon=True).start()
    listen = flow.port()
    config = {**os.environ, "T2_GAME_DATABASE_URL": flow.DSN, "T2_GAME_AUTHORITY_KEY": flow.KEY,
              "T2_GAME_ACCOUNT_PURGE_KEY": flow.PURGE_KEY, "T2_GAME_NOTICE_KEY": flow.NOTICE,
              "T2_GAME_PLATFORM_ORIGIN": f"http://127.0.0.1:{platform.server_port}",
              "T2_GAME_LISTEN": f"127.0.0.1:{listen}", "T2_GAME_INTERNAL_LISTEN": f"127.0.0.1:{flow.port()}"}
    subprocess.run([flow.BINARY, "initialize"], env=config, check=True)
    child = subprocess.Popen([flow.BINARY, "immediate"], env=config, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    def call(path, body=None, owner="messages-properties", expected=200):
        req = Request(f"http://127.0.0.1:{listen}/api/game/v1/{path}",
                      data=json.dumps(body).encode() if body is not None else None,
                      headers={"Authorization": f"Bearer {owner}", "Content-Type": "application/json"})
        try:
            with urlopen(req, timeout=5) as response:
                assert response.status == expected
                return json.loads(response.read())["data"]
        except HTTPError as error:
            assert error.code == expected, (path, error.code, expected, error.read())
    try:
        flow.wait(lambda: child.poll() is None and _ready(listen), "分页服务启动")
        with psycopg.connect(flow.DSN, autocommit=True) as db:
            verify(call, db)
            path, middle = verify_large_page(call, db)
            for query in ("", "?after=0", f"?from={middle}", f"?after=0&from={middle}"):
                samples = []
                for n in range(210):
                    start = time.perf_counter_ns()
                    call(path + query, expected=400 if "&" in query else 200)
                    if n >= 10:
                        samples.append((time.perf_counter_ns() - start) / 1_000_000)
                print(json.dumps({"messages": 10001, "query": query or "latest", "samples": len(samples),
                                  "median_ms": statistics.median(samples), "p95_ms": sorted(samples)[189]}), flush=True)
    finally:
        child.terminate()
        child.wait(timeout=10)
        platform.shutdown()


def _ready(listen):
    try:
        with urlopen(f"http://127.0.0.1:{listen}/api/game/v1/ready", timeout=1) as response:
            return response.status == 200
    except OSError:
        return False


if __name__ == "__main__":
    main()
