"""Generate counterbalanced queries or score a private result set against local evidence."""
import argparse
import json
import statistics
from pathlib import Path
from urllib.parse import urlsplit
import match_control as match

HERE = Path(__file__).resolve().parent
SITES = {"wiki.biligame.com", "www.wowhead.com", "overwatchitemtracker.com",
         "clip.cafe", "animeclipsraw.fr"}
SUFFIX = {
    "中文": "中文 配音 台词 语音 试听",
    "日文": "日本語 セリフ ボイス 試聴",
    "英文": "English voice lines audio clips",
}
FIELDS = {"A": ("actor", "work", "name"), "B": ("actor", "name"), "C": ("work", "name")}


def queries():
    for index, case in enumerate(match.table(HERE / "cases.tsv")):
        for offset in range(3):
            arm = "ABC"[(index + offset) % 3]
            terms = " ".join('"' + case[k] + '"' for k in FIELDS[arm])
            yield dict(case, arm=arm, query=terms + " " + SUFFIX[case["lang"]])


def key(row):
    return row["id"], row["lang"], row["arm"]


def score(raw, evidence):
    rows = json.loads(raw.read_text(encoding="utf-8-sig"))
    expected = {key(r): r for r in queries()}
    if len(rows) != len(expected) or {key(r) for r in rows} != set(expected):
        raise ValueError("每个固定样本需要 A、B、C 各一条记录")
    for row in rows:
        if any(row[k] != v for k, v in expected[key(row)].items()):
            raise ValueError("检索条件被更改")
        if (not isinstance(row["urls"], list) or len(row["urls"]) != 5
                or not all(isinstance(u, str) and u.startswith(("https://", "http://")) for u in row["urls"])
                or not isinstance(row["ms"], (int, float)) or row["ms"] < 0):
            raise ValueError("需要前五个网址和非负毫秒耗时")
    samples, groups = match.load_evidence(evidence)
    if not groups:
        raise ValueError("缺少已校验的本地参考组，不能将缺失证据计为零命中")
    results = match.match_results(rows, samples, groups)
    print("有参考组的角色与语种数", sum(bool(groups.get((r["id"], r["lang"]))) for r in rows if r["arm"] == "A"))
    for arm in FIELDS:
        inputs = [r for r in rows if r["arm"] == arm]
        hits = [r for r in results if r["arm"] == arm and r["qualified"]]
        site_hits = sum(any(urlsplit(u).hostname in SITES for u in r["urls"]) for r in inputs)
        print(arm, "来源域名", site_hits, "已核实组", f"{len(hits)}/{len(inputs)}",
              "耗时中位数(ms)", statistics.median(r["ms"] for r in inputs),
              [(r["id"], r["lang"], r["matched_clips"]) for r in hits])
    return results


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--results", type=Path, help="已保存的私有检索记录")
    cli.add_argument("--evidence", type=Path, default=HERE, help="含 sample.tsv 的本地 coverage 目录")
    args = cli.parse_args()
    if args.results:
        score(args.results, args.evidence)
    else:
        print(json.dumps(list(queries()), ensure_ascii=False, indent=2))
