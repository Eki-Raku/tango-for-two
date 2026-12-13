"""Offline checks. No model, remote service, or persistent audio needed."""

import unittest
import json
from discovery import pages, public, rows
from serve import single


class Studio(unittest.TestCase):
    def test_language(self):
        self.assertTrue(single("灯还亮着呢。", "中文"))
        self.assertTrue(single("こんにちは。", "日文"))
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


if __name__ == "__main__":
    unittest.main()
