"""用真实角色接口和 PostgreSQL 检查同版本保存、迟到重试与改回原值。"""
from concurrent.futures import ThreadPoolExecutor
import json
import threading
from uuid import uuid4

import psycopg


def fields(value):
    return {"name": f"资料 {value}", "profile": {"background": value}}


def put(call, role_id, device, revision, value, expected):
    status, body = call(f"roles/{role_id}/profile", {
        "profile_revision": revision, **fields(value),
    }, method="PUT", owner=device, expected=expected, with_envelope=True)
    assert body["code"] == status, body
    if status == 409:
        assert body["msg"] == "role_profile_changed" and body["data"] is None, body
        return status, None
    data = body["data"]
    assert data["role_id"] == role_id, data
    assert all(data[key] == expected for key, expected in fields(value).items()), data
    return status, data["profile_revision"]


def verify_readback(call, db, account, role_id, devices, revision, value):
    content = fields(value)
    for device in devices:
        snapshot = call("account/snapshot", owner=device)
        row, = snapshot["roles"]
        assert (row["role_id"], row["profile_revision"], snapshot["position"]) == (
            role_id, revision, revision,
        ), snapshot
        assert all(row[key] == expected for key, expected in content.items()), row

    saved_revision, name, profile, write_tx = db.execute(
        """SELECT profile_revision, name, profile, xmin::text FROM game_role
           WHERE account_id=%s AND role_id=%s""", (account, role_id),
    ).fetchone()
    assert (saved_revision, name, profile) == (revision, content["name"], content["profile"])
    published = db.execute(
        """SELECT position FROM game_account_change
           WHERE account_id=%s AND role_id=%s AND kind='role' ORDER BY position""",
        (account, role_id),
    ).fetchall()
    # 注册占第一条位置。其后的每次资料改动都恰好同步一次。
    assert [position for (position,) in published] == list(range(1, revision + 1)), published
    return write_tx


def new_role(call, db):
    account = f"isolated-profile-write-{uuid4()}"
    role_id = str(uuid4())
    devices = account + "|mac", account + "|phone"
    call("roles", {"role_id": role_id, "native_shared": True, **fields("A")},
         owner=devices[0], expected=201)
    tx = verify_readback(call, db, account, role_id, devices, 1, "A")
    return account, role_id, devices, tx


def report(label, responses):
    print("共享资料写入 " + json.dumps({"场景": label, "回执": responses}, ensure_ascii=False), flush=True)


def verify(call, dsn):
    # 每步依次为设备、请求修订、提交内容、预期 HTTP、落盘修订、落盘内容。
    mac, phone = 0, 1
    cases = [
        ("原值先于新值", [(mac, 1, "A", 200, 1, "A"), (phone, 1, "B", 200, 2, "B")]),
        ("新值先于原值", [(phone, 1, "B", 200, 2, "B"), (mac, 1, "A", 409, 2, "B")]),
        ("同一新值", [(mac, 1, "B", 200, 2, "B"), (phone, 1, "B", 409, 2, "B")]),
        ("双方均保存原值", [(mac, 1, "A", 200, 1, "A"), (phone, 1, "A", 200, 1, "A")]),
        ("不同新值", [(mac, 1, "B", 200, 2, "B"), (phone, 1, "C", 409, 2, "B")]),
        ("迟到重试及重新读取后空改动", [
            (mac, 1, "B", 200, 2, "B"),
            (mac, 1, "B", 409, 2, "B"),
            (phone, 2, "B", 200, 2, "B"),
        ]),
        ("A→B→A 后旧修订仍失效", [
            (mac, 1, "B", 200, 2, "B"),
            (phone, 2, "A", 200, 3, "A"),
            (mac, 1, "A", 409, 3, "A"),
            (mac, 1, "B", 409, 3, "A"),
            (phone, 2, "A", 409, 3, "A"),
        ]),
    ]
    with psycopg.connect(dsn, autocommit=True) as db:
        for label, steps in cases:
            account, role_id, devices, last_tx = new_role(call, db)
            last_revision = 1
            responses = []
            for device, supplied, desired, status, revision, value in steps:
                actual = put(call, role_id, devices[device], supplied, desired, status)
                assert actual == (status, revision if status == 200 else None), (label, actual)
                tx = verify_readback(call, db, account, role_id, devices, revision, value)
                assert (tx != last_tx) == (revision != last_revision), (label, supplied, desired)
                last_tx, last_revision = tx, revision
                responses.append({"设备": ("Mac", "手机")[device], "请求修订": supplied,
                                  "HTTP": actual[0], "返回修订": actual[1], "落盘修订": revision, "落盘内容": value})
            report(label, responses)

        for first in ("A", "B"):
            account, role_id, devices, initial_tx = new_role(call, db)
            barrier = threading.Barrier(2)

            def concurrent_save(device):
                barrier.wait(timeout=4)
                return put(call, role_id, devices[device], 1, (first, "B")[device], (200, 409))

            with ThreadPoolExecutor(max_workers=2) as pool:
                mac_result, phone_result = pool.map(concurrent_save, (mac, phone))
            if first == "A":
                assert mac_result in ((200, 1), (409, None)) and phone_result == (200, 2)
            else:
                assert sorted((mac_result, phone_result)) == [(200, 2), (409, None)]
            final_tx = verify_readback(call, db, account, role_id, devices, 2, "B")
            assert final_tx != initial_tx
            report(f"同时提交 {first} 与 B", {"Mac": mac_result, "手机": phone_result,
                                             "落盘修订": 2, "落盘内容": "B"})
