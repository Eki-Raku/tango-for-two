"""Offline regression tests. All fixtures are in memory."""

import hashlib
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.dont_write_bytecode = True
import match_control as control


SCENE = "https://clip.cafe/example-work-2001/"
FIRST = SCENE + "first-scene/t/1"
SECOND = SCENE + "second-scene/"
JAINA = "https://www.wowhead.com/ptr/npc=154466/jaina-proudmoore"
ARKNIGHTS = "https://wiki.biligame.com/arknights/阿米娅"
TRACER = "https://overwatchitemtracker.com/sounds/?hero=tracer"


def row(ident, lang, urls, arm="A"):
    return dict(id=ident, lang=lang, arm=arm, urls=urls, actor="Actor", work="Work",
                name="Character", query="Actor Character Work")


def group(urls, page=None):
    return control.Group(page, {control.url_key(url): {str(i)} for i, url in enumerate(urls)})


class MatchTests(unittest.TestCase):
    def setUp(self):
        self.samples = {"G2": ("吉安娜", "魔兽世界"), "G3": ("猎空", "守望先锋"),
                        "G4": ("阿米娅", "明日方舟")}
        self.groups = {("F1", "英文"): [group([FIRST, SECOND])]}
        files = ["https://assets.example/one.ogg", "https://assets.example/two.ogg"]
        for ident, lang, raw_page in (
            ("G2", "英文", JAINA),
            ("G3", "英文", TRACER),
            ("G4", "中文", ARKNIGHTS + "/默认/中文-普通话"),
        ):
            page = control.game_page(control.url_key(raw_page), *self.samples[ident])
            self.groups[ident, lang] = [group(files, page)]

    def match(self, ident, lang, urls, expected):
        result, = control.match_results([row(ident, lang, urls, "B")], self.samples, self.groups)
        clips, hits, qualified = expected
        self.assertEqual(result, dict(id=ident, lang=lang, arm="B", matched_clips=clips,
                                      matched_urls=hits, qualified=qualified))

    def test_exact_scene_urls(self):
        self.match("F1", "英文", [FIRST, SECOND], (2, 2, True))
        self.match("F1", "英文", [FIRST, FIRST + "?utm_source=search"], (1, 1, False))
        self.match("F1", "日文", [FIRST, SECOND], (0, 0, False))
        self.match("F2", "英文", [FIRST, SECOND], (0, 0, False))

    def test_aggregation_other_scenes_and_selectors_do_not_count(self):
        self.match("F1", "英文", [
            SCENE, SCENE + "different-scene", FIRST.replace("/t/1", "/t/10"),
            FIRST.replace("/t/1", ""), SECOND + "?episode=2",
        ], (0, 0, False))
        self.match("F1", "英文", [FIRST, SECOND + "#t=12"], (1, 1, False))

    def test_five_result_limit_and_two_clips_in_the_same_group(self):
        self.match("F1", "英文", [FIRST, SCENE, SCENE, SCENE, SCENE, SECOND], (1, 1, False))
        self.groups["F1", "英文"][0].clips[control.url_key(SECOND)] = {"0"}
        self.match("F1", "英文", [FIRST, SECOND], (1, 2, False))
        self.groups["F1", "英文"] = [
            group([FIRST, SCENE + "third"]), group([SCENE + "fourth", SECOND]),
        ]
        self.match("F1", "英文", [FIRST, SECOND], (2, 2, False))

    def test_bwiki_only_preset_work_and_character_titles(self):
        self.match("G4", "中文", [ARKNIGHTS + "#语音", ARKNIGHTS + "/语音记录"], (2, 2, True))
        encoded = ARKNIGHTS.replace("阿米娅", "%E9%98%BF%E7%B1%B3%E5%A8%85")
        self.match("G4", "中文", [ARKNIGHTS, encoded], (2, 1, True))
        self.match("G4", "日文", [ARKNIGHTS], (0, 0, False))
        self.match("G4", "中文", [
            ARKNIGHTS + "/近卫", ARKNIGHTS + "?oldid=123", ARKNIGHTS.replace("/arknights/", "/ys/"),
            ARKNIGHTS.replace("wiki.biligame.com", "wiki.biligame.com.example"),
            ARKNIGHTS.replace("wiki.biligame.com", "example@wiki.biligame.com"),
        ], (0, 0, False))

    def test_wowhead_entity_and_tracer_query(self):
        self.match("G2", "英文", ["https://wowhead.com/npc=154466#sounds"], (2, 1, True))
        self.match("G2", "英文", [
            JAINA.replace("154466", "154465"), JAINA.replace("/ptr/", "/classic/"),
            JAINA.replace("npc=", "quest="), JAINA.replace("www.wowhead.com", "not-wowhead.com"),
            JAINA + "/other",
        ], (0, 0, False))
        self.match("G3", "英文", [TRACER + "&utm_source=search"], (2, 1, True))
        self.match("G3", "英文", [
            TRACER.split("?")[0], TRACER.replace("tracer", "mercy"), TRACER + "&hero=mercy",
        ], (0, 0, False))

    def test_exact_audio_file_can_identify_a_reviewed_clip(self):
        source = "https://animeclipsraw.fr/wp-content/uploads/2023/01/voice-1.mp3"
        self.groups["A3", "日文"] = [group([source, source.replace("-1", "-2")])]
        self.match("A3", "日文", [
            "https://animeclipsraw.fr/character-voice/", source, source.replace("-1", "-3"),
        ], (1, 1, False))


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.coverage = Path("storymode/coverage")
        self.private = self.coverage.parent / "voice-studio/private"
        self.review = self.coverage / "p1/review"
        self.wav = b"reviewed audio"
        self.digest = hashlib.sha256(self.wav).hexdigest()
        self.raw = b"original recording"
        self.cut = dict(clip="F1v1", language="英文", start="1", end="3")
        self.clip = dict(id="0" * 32, source=FIRST, digest=self.digest)
        self.meta = dict(spec=self.cut.copy(), source=FIRST, digest=self.digest,
                         raw=hashlib.sha256(self.raw).hexdigest())
        self.approved = {"F1v1": self.digest}
        self.receipt = dict(name="Character", work="Work", evidence=dict(calls=1, urls=[SCENE]),
                            groups=[dict(page=SCENE, language="英文", clips=[self.clip])])
        self.expected_filename = hashlib.sha256(b'["search-v4", "Character", "Work"]').hexdigest()[:32]
        self.files = {
            self.review / "F1v1.wav": self.wav,
            self.coverage / "p1/F1v1.wav": self.raw,
            self.private / "audio" / (self.clip["id"] + ".wav"): self.wav,
        }

    def groups(self):
        objects = {
            self.review / "approved.json": self.approved,
            self.review / "F1v1.json": self.meta,
            self.private / f"{self.expected_filename}.json": self.receipt,
        }

        def read_bytes(path):
            if path not in self.files:
                raise FileNotFoundError(path)
            return self.files[path]

        with (patch.object(control, "table", return_value=[self.cut]),
              patch.object(control, "read_object", side_effect=lambda path: objects.get(path, {})),
              patch.object(Path, "read_bytes", read_bytes)):
            reviewed = control.reviewed_clips(self.coverage)
            return list(control.receipt_groups(self.private, "F1", "Character", "Work", reviewed))

    def test_verified_scene_is_bound_to_receipt_and_approved_audio(self):
        (lang, group), = self.groups()
        self.assertEqual(lang, "英文")
        self.assertIsNone(group.page)
        self.assertEqual(group.clips, {control.url_key(FIRST): {self.digest}})
        self.clip["source"] = SECOND
        self.assertEqual(self.groups(), [])

    def test_invalid_hash_or_missing_audio_fails_closed(self):
        valid = self.files.copy()
        for path in valid:
            with self.subTest(path=path):
                self.files[path] = b"modified"
                self.assertEqual(self.groups(), [])
                self.files = valid.copy()
        self.files.pop(self.review / "F1v1.wav")
        self.assertEqual(self.groups(), [])

    def test_approval_language_and_search_receipt_are_required(self):
        self.receipt["evidence"]["calls"] = 0
        self.assertEqual(self.groups(), [])
        self.receipt["evidence"]["calls"] = 1
        self.receipt["groups"][0]["language"] = "日文"
        self.assertEqual(self.groups(), [])
        self.receipt["groups"][0]["language"] = "英文"
        self.approved.clear()
        self.assertEqual(self.groups(), [])

    def test_main_reads_input_next_to_the_script(self):
        raw = [row("F1", "英文", [FIRST], "C")]
        samples, groups = {}, {("F1", "英文"): [group([FIRST, SECOND])]}
        with (patch.object(Path, "read_text", autospec=True, return_value=json.dumps(raw)) as read_text,
              patch.object(control, "load_evidence", return_value=(samples, groups))):
            result, = control.main()
        self.assertEqual(read_text.call_args.args[0], control.COVERAGE / "control_raw.json")
        self.assertEqual((result["arm"], result["matched_clips"], result["qualified"]), ("C", 1, False))


if __name__ == "__main__":
    unittest.main()
