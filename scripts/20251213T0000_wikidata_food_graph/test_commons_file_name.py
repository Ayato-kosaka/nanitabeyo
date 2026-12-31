#!/usr/bin/env python3
"""Wikimedia Commons の URL から、ファイル名を途中で切らずに取り出せること。

ファイル名には `&`・`?`・`#` が使える（URL の中では %26・%3F・%23 で書かれる）。URL 全体を先に
デコードすると、これらを区切りとみなして名前が切れ、存在しない画像の URL を DB に入れてしまう。

同じ処理が 2 つのスクリプトにあるため、両方を検査する。BigQuery のライブラリを必要とするスクリプトも
あるので、import せず、対象の関数だけをソースから取り出して実行する。
"""

import ast
import hashlib
import re
import unicodedata
import unittest
import urllib.parse
from pathlib import Path
from typing import Optional

SCRIPTS = Path(__file__).resolve().parents[1]
SOURCES = (
    SCRIPTS / "20251213T0000_wikidata_food_graph/4_2_process_images.py",
    SCRIPTS / "generate-dish-categories/resolve_commons_url.py",
)
FUNCTIONS = ("extract_title", "canonize_filename", "generate_commons_url_from_title")


def load(path: Path) -> dict:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    tree.body = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in FUNCTIONS]
    scope = {"hashlib": hashlib, "re": re, "unicodedata": unicodedata, "urllib": urllib, "Optional": Optional}
    exec(compile(tree, str(path), "exec"), scope)
    return scope


class CommonsFileNameTest(unittest.TestCase):
    def test_file_name(self):
        file_path = "http://commons.wikimedia.org/wiki/Special:FilePath/"
        upload = "https://upload.wikimedia.org/wikipedia/commons/"
        cases = {
            file_path + "Rice%20%26%20bean%2CKatori.JPG": "Rice & bean,Katori.JPG",
            file_path + "Rice & bean.JPG": "Rice & bean.JPG",
            file_path + "What%3F%20No.%231.jpg?width=300": "What? No.#1.jpg",
            file_path + "Ramen.jpg#section": "Ramen.jpg",
            upload + "a/ab/Rice_%26_bean%3F.jpg": "Rice_&_bean?.jpg",
            upload + "thumb/a/ab/Rice_%26_bean%231.jpg/300px-Rice_%26_bean%231.jpg": "Rice_&_bean#1.jpg",
            "https://example.com/images/Rice%26bean.jpg?x=1": "Rice&bean.jpg",
        }
        for path in SOURCES:
            for url, expected in cases.items():
                with self.subTest(script=path.name, url=url):
                    self.assertEqual(load(path)["extract_title"](url), expected)

    def test_url_is_built_from_the_whole_name(self):
        name = "Rice_&_bean,Katori.JPG"
        digest = hashlib.md5(name.encode("utf-8")).hexdigest()
        expected = f"https://upload.wikimedia.org/wikipedia/commons/{digest[0]}/{digest[:2]}/{urllib.parse.quote(name)}"
        for path in SOURCES:
            with self.subTest(script=path.name):
                scope = load(path)
                title = scope["extract_title"](
                    "http://commons.wikimedia.org/wiki/Special:FilePath/Rice%20%26%20bean%2CKatori.JPG"
                )
                self.assertEqual(scope["generate_commons_url_from_title"](title), expected)


if __name__ == "__main__":
    unittest.main()
