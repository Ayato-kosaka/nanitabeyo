#!/usr/bin/env python3
"""argparse の `help` / `description` / `epilog` に **素の `%`** を混ぜないことを固定する。

## なぜ要るか — CI が 1 か月赤いまま気づけなかった

2026-12-21 に PR Check が落ちた。原因は `measure_google_fallback_avoidable.py` の

    help="… «その半径だったら何 % 返せたか» を …"

で、**Python 3.14 から `add_argument()` が help 文字列の `%` 書式を即座に検査するようになった**
（`argparse._check_help` → `_expand_help` → `help_string % params`）。`% 返` は不正な変換指定なので
`ValueError: badly formed help string` で**パーサの構築ごと落ちる**。

厄介なのは**ローカルでは再現しない**ことで、Python 3.13 までは `--help` を描画するときにしか
展開しない。runner が 3.14 へ上がった時点で、**コードを 1 行も変えていないのに**赤くなる。

## 水平展開（CLAUDE.md §5）

欠陥をパターンで言い直すと「**人間向けの文章へ素の `%` を書いており、それが書式文字列として
解釈される経路に載っていた**」。リポジトリ全体の `.py` を AST で走査したところ 3 箇所あり、
同じ PR で 3 つとも直した。残り 2 つはユニットテストが無いので CI では見えないが、
`db-script-run.yml` から流した瞬間に同じ例外で落ちる状態だった。

このテストは個別の文言ではなく**「この形を復活させない」**ことを固定する。
"""

from __future__ import annotations

import ast
import pathlib
import re
import unittest

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
CHECKED_KEYWORDS = ("help", "description", "epilog")
SKIP_PARTS = {"node_modules", ".venv", "venv", ".git"}


def iter_python_files():
    for path in sorted(REPO_ROOT.rglob("*.py")):
        if SKIP_PARTS & set(path.parts):
            continue
        yield path


def find_bare_percent(path: pathlib.Path) -> list[str]:
    """`help=` などに渡された文字列リテラルのうち、素の `%` を含むものを返す。"""
    try:
        tree = ast.parse(path.read_text(encoding="utf-8"))
    except SyntaxError:
        # 走査が目的なので、構文エラーのファイルはこのテストの対象外にする
        return []

    findings: list[str] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        for keyword in node.keywords:
            if keyword.arg not in CHECKED_KEYWORDS:
                continue
            value = keyword.value
            if not isinstance(value, ast.Constant) or not isinstance(value.value, str):
                continue
            text = value.value
            # argparse は `help % params` を行う。`%%`（リテラルの %）と
            # `%(name)s`（既定値の埋め込み）だけが許される。
            for match in re.finditer(r"%(.?)", text):
                if match.group(1) in ("%", "("):
                    continue
                rel = path.relative_to(REPO_ROOT)
                findings.append(
                    f"{rel}:{value.lineno} ({keyword.arg}) … "
                    f"{text[max(0, match.start() - 20):match.start() + 10]!r} …"
                )
                break
    return findings


class ArgparseHelpStringsTest(unittest.TestCase):
    def test_no_bare_percent_in_argparse_help(self):
        findings: list[str] = []
        for path in iter_python_files():
            findings.extend(find_bare_percent(path))
        self.assertEqual(
            findings,
            [],
            "argparse の help 文字列に素の `%` があります。`%%` へ直してください"
            "（Python 3.14 は add_argument() の時点で ValueError を投げます）:\n"
            + "\n".join(findings),
        )

    def test_detector_catches_the_shape_it_is_meant_to_catch(self):
        """検出器自体が空振りしていないことを固定する（テストが «常に緑» になるのを防ぐ）。"""
        tmp = REPO_ROOT / "scripts" / "ops-checks" / "_argparse_help_probe.py"
        tmp.write_text(
            'import argparse\n'
            'p = argparse.ArgumentParser()\n'
            'p.add_argument("--x", help="何 % 返せたか")\n',
            encoding="utf-8",
        )
        try:
            self.assertEqual(len(find_bare_percent(tmp)), 1)
        finally:
            tmp.unlink()


if __name__ == "__main__":
    unittest.main()
