"""#2194 BigQuery の «1 本で読んでよい量» の歯止めが、どの経路でも外れないこと。

google-cloud-bigquery は CI に無いので、要る形だけの代役を差し込む。

    python3 -m unittest scripts/20260808T0000_restaurant/test_pipeline_bytes_limit.py
"""

from __future__ import annotations

import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent


class FakeJobConfig:
    def __init__(self, **values: object) -> None:
        self.values = values


class FakeClient:
    estimate = 0

    def __init__(self, **kwargs: object) -> None:
        self.default = kwargs["default_query_job_config"]
        self.calls: list[tuple[str, dict]] = []

    def query(self, sql: str, *, job_config: FakeJobConfig, location: str) -> mock.Mock:
        self.calls.append((sql, job_config.values))
        return mock.Mock(total_bytes_processed=self.estimate, result=lambda: ["row"])

    @property
    def executed(self) -> list[tuple[str, dict]]:
        return [call for call in self.calls if not call[1].get("dry_run")]


def load_pipeline_common() -> types.ModuleType:
    bigquery = types.ModuleType("google.cloud.bigquery")
    bigquery.QueryJobConfig = FakeJobConfig
    bigquery.Client = FakeClient
    bigquery.ScalarQueryParameter = object
    bigquery.WriteDisposition = types.SimpleNamespace(WRITE_APPEND="WRITE_APPEND")
    cloud = types.ModuleType("google.cloud")
    cloud.bigquery = bigquery
    google = types.ModuleType("google")
    google.cloud = cloud
    # 代役のまま sys.modules に残すと、同じプロセスのほかのテストが本物を読めなくなる
    fakes = {"google": google, "google.cloud": cloud, "google.cloud.bigquery": bigquery}
    module = types.ModuleType("pipeline_common_under_test")
    module.__file__ = str(HERE / "pipeline_common.py")
    with mock.patch.dict(sys.modules, {**fakes, module.__name__: module}):
        exec(compile((HERE / "pipeline_common.py").read_text(encoding="utf-8"), module.__file__, "exec"), module.__dict__)
    return module


common = load_pipeline_common()


class BytesLimitTest(unittest.TestCase):
    def _pipeline(self, *, estimate: int, limit: int = 1000) -> object:
        pipeline = common.BigQueryPipeline(common.PipelineConfig(max_bytes_billed=limit))
        pipeline.client.estimate = estimate
        return pipeline

    def test_runs_within_the_limit_and_passes_it_along(self) -> None:
        pipeline = self._pipeline(estimate=1000)
        with self.assertLogs(common.LOGGER, "INFO") as logs:
            self.assertEqual(["row"], pipeline.execute("SELECT 1"))
        self.assertIn("1,000 バイト", logs.output[0])
        self.assertEqual([1000], [c["maximum_bytes_billed"] for _, c in pipeline.client.executed])

    def test_stops_before_running_when_the_estimate_is_too_large(self) -> None:
        pipeline = self._pipeline(estimate=1001)
        with self.assertRaisesRegex(common.QueryTooLargeError, "BQ_MAX_BYTES_BILLED"):
            pipeline.execute("SELECT 1")
        self.assertEqual([], pipeline.client.executed)

    def test_direct_client_calls_are_covered_by_the_client_default(self) -> None:
        pipeline = self._pipeline(estimate=0, limit=77)
        self.assertEqual(77, pipeline.client.default.values["maximum_bytes_billed"])

    def test_sql_files_keep_the_limit(self) -> None:
        pipeline = self._pipeline(estimate=0, limit=77)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "tables.sql"
            path.write_text("CREATE TABLE `${DATASET}.t` (id INT64);", encoding="utf-8")
            pipeline.execute_sql_file(path)
        self.assertEqual([77], [c["maximum_bytes_billed"] for _, c in pipeline.client.executed])

    def test_an_unset_or_empty_setting_never_means_unlimited(self) -> None:
        for value in ({}, {"BQ_MAX_BYTES_BILLED": ""}, {"BQ_MAX_BYTES_BILLED": " "}):
            with self.subTest(value=value), mock.patch.dict(os.environ, value, clear=True):
                self.assertEqual(1024**3, common.PipelineConfig().max_bytes_billed)

    def test_the_setting_can_be_raised_but_not_removed(self) -> None:
        with mock.patch.dict(os.environ, {"BQ_MAX_BYTES_BILLED": "5000"}, clear=True):
            self.assertEqual(5000, common.PipelineConfig().max_bytes_billed)
        for value in ("0", "-1", "none", "10GB"):
            with self.subTest(value=value), mock.patch.dict(os.environ, {"BQ_MAX_BYTES_BILLED": value}):
                with self.assertRaises(ValueError):
                    common.PipelineConfig()


if __name__ == "__main__":
    unittest.main()
