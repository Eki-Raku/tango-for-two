"""Offline checks. No model, remote service, or persistent audio needed."""

import unittest
import json
import tempfile
from pathlib import Path
from unittest.mock import patch
import numpy as np
import discovery
from discovery import pages, public, rows
from serve import single


class Studio(unittest.TestCase):
    def test_language(self):
        self.assertTrue(single("灯还亮着呢。", "中文"))
        self.assertTrue(single("こんにちは。", "日文"))
        self.assertTrue(single("Good morning.", "英文"))
        self.assertFalse(single("Good 早上好", "英文"))
        for lang in ("中文", "日文"):
            self.assertFalse(single("おかえり。灯还亮着呢。", lang))
            self.assertFalse(single("你好，hello", lang))

    def test_source(self):
        good = "https://wiki.biligame.com/ys/小雨"
        self.assertEqual(len(pages("小雨", "原神", [good, good])), 1)
        self.assertFalse(pages("小雨", "明日方舟", [good]))
        self.assertFalse(
            pages("小雨", "原神", [good + "乙", good.replace(".com/", ".com.invalid/")])
        )

    def test_voice_labels(self):
        markup = 'class="operator-page-label-cell"><div class="bikit-audio" data-src="j"></div>（日）<div class="bikit-audio" data-src="c"></div>（中）<div class="operator-page-value-cell"><p>你好</p></div>'
        self.assertEqual(
            list(rows("arknights", markup)), [("日文", "你好", "j"), ("中文", "你好", "c")]
        )

    def test_public(self):
        g = dict(
            id="g",
            page="private-url",
            language="中文",
            sampleText="试音",
            translated=False,
            clips=[
                dict(
                    id=str(i),
                    text="你好",
                    duration=2,
                    source="private-url",
                    digest="private-digest",
                )
                for i in range(3)
            ],
        )
        response = public(dict(groups=[g]))
        self.assertNotIn("private", json.dumps(response))
        self.assertEqual(len(response["groups"][0]["clips"]), 3)

    def test_english_row(self):
        markup = ('class="operator-page-label-cell">'
                  '<div class="bikit-audio" data-src="e"></div>（英）'
                  '<div class="operator-page-value-cell"><p>早</p></div>')
        self.assertEqual(list(rows("arknights", markup)), [("英文", "早", "e")])

    def test_game_audio(self):
        import game_extra
        self.assertEqual(game_extra.groups("小雨", "虚构作品", []), [])
        with tempfile.TemporaryDirectory() as folder, patch.object(discovery, "AUDIO", Path(folder)):
            def clip(rate):
                return dict(source=str(rate), text="line", pcm=np.sin(rate * np.arange(36000)))
            entry = dict(page="test", language="英文", clips=[clip(0.1), clip(0.1)])
            self.assertIsNone(discovery.prepare_group("小雨", "测试", entry))
            entry["clips"].append(clip(0.2))
            group = discovery.prepare_group("小雨", "测试", entry)
            self.assertEqual(len(group["clips"]), 2)
            self.assertTrue(single(group["sampleText"], "英文"))


if __name__ == "__main__":
    unittest.main()
