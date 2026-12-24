"""#2194 営業時間を写すスクリプトの、DB が要らない部分。

行を消して入れ直す側は `tests/test_6_6_copy_opening_hours.sh` が本物の PostgreSQL で見る。

    python3 -m unittest scripts/20260808T0000_restaurant/test_copy_opening_hours.py
"""

from __future__ import annotations

import contextlib
import importlib.util
import io
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("copy_opening_hours", HERE / "6_6_copy_opening_hours.py")
copy_hours = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(copy_hours)

HEADER = ",".join(copy_hours.CSV_COLUMNS)


class ArgsTest(unittest.TestCase):
    def _rejected(self, *argv: str) -> str:
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr), self.assertRaises(SystemExit) as raised:
            copy_hours.parse_args(list(argv))
        self.assertEqual(2, raised.exception.code)
        return stderr.getvalue()

    def test_public_needs_the_flag_even_without_apply(self) -> None:
        message = self._rejected("import", "--schema", "public", "--file", "a.csv")
        self.assertIn("--allow-public", message)

    def test_import_does_not_write_by_default(self) -> None:
        args = copy_hours.parse_args(["import", "--schema", "dev", "--file", "a.csv"])
        self.assertFalse(args.apply)
        self.assertFalse(args.overwrite_newer)

    def test_import_needs_an_explicit_schema(self) -> None:
        self.assertIn("--schema", self._rejected("import", "--file", "a.csv"))


class CheckCsvTest(unittest.TestCase):
    def _check(self, *lines: str) -> int:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "hours.csv"
            path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            return copy_hours.check_csv(path)

    def test_counts_rows(self) -> None:
        row = "p1,osm,1,09:00:00,18:00:00,2026-08-23 00:00:00+00,"
        self.assertEqual(1, self._check(HEADER, row))

    def test_rows_written_by_people_are_refused(self) -> None:
        for source in ("user", "owner"):
            with self.subTest(source=source), self.assertRaisesRegex(ValueError, "2 行目.*写せません"):
                self._check(HEADER, f"p1,{source},1,09:00:00,18:00:00,2026-08-23 00:00:00+00,")

    def test_other_files_are_refused(self) -> None:
        with self.assertRaisesRegex(ValueError, "見出し"):
            self._check("restaurant_id,source", "x,osm")

    def test_empty_file_is_refused(self) -> None:
        with self.assertRaisesRegex(ValueError, "行がありません"):
            self._check(HEADER)


if __name__ == "__main__":
    unittest.main()
