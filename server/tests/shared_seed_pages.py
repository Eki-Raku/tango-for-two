"""验证共享建角保存的逐条记忆在两会话、多角色以及多页时间线保持同一身份。"""
from uuid import uuid4

import psycopg


def verify(call, dsn):
    account = "seed-pages"
    mac, phone = (account + "|" + device for device in ("mac", "phone"))
    seen = set()
    for count in (0, 1, 2, 9, 12):
        role = str(uuid4())
        seeds = [{"source_id": f"seed-{i}", "title": f"初始 {i}", "content": f"相同来源 {i}\n角色 {count}",
                  "tags": [f"标签 {i}"]} for i in range(count)]
        registration = dict(role_id=role, name="合成角色", profile={}, timezone="Asia/Taipei",
                            native_shared=True, initial_memories=seeds)
        call("roles", registration, owner=mac, expected=201)
        call("roles", {**registration, "initial_memories": seeds[::-1]}, owner=phone, expected=201)
        path = f"roles/{role}/timeline"
        initial = call(path, owner=phone)["facts"]
        assert len(initial) == count
        ids = {fact["fact_id"] for fact in initial}
        assert len(ids) == count and ids.isdisjoint(seen)
        seen.update(ids)
        expected = {s["title"]: (s["content"], s["tags"]) for s in seeds}
        actual = {f["body"]["title"]: (f["body"]["content"], f["body"]["tags"]) for f in initial}
        assert actual == expected and all(f["kind"] == "seed" for f in initial)

        # 用较新的普通事实把列表撑过一页，同一时刻下让 ID 决定稳定次序。
        ordinary = sorted((str(uuid4()) for _ in range(42)), reverse=True)
        with psycopg.connect(dsn) as db, db.cursor() as cursor:
            cursor.executemany(
                """INSERT INTO game_fact(account_id,role_id,fact_id,kind,local_day,created_at,body)
                   VALUES (%s,%s,%s,'chat','2099-01-01','2099-01-01T00:00:00Z','{}'::jsonb)""",
                [(account, role, ident) for ident in ordinary],
            )
        wanted = [f["fact_id"] for f in initial] + ordinary
        for device in (phone, mac, phone):
            first = call(path, owner=device)
            assert len(first["facts"]) == 40 and first["next_fact"] == wanted[39]
            last = call(f"{path}?before_fact={first['next_fact']}", owner=device)
            assert last["next_fact"] is None
            assert [f["fact_id"] for f in first["facts"] + last["facts"]] == wanted
    print("5 个角色、24 条初始记忆、210 条普通事实，两会话共 15 次逐页读回通过", flush=True)
