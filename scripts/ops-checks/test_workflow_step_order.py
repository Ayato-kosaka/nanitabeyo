"""checkout より前の run が、まだ存在しないフォルダで動こうとしていないことを確かめる。

job の `defaults.run.working-directory` は checkout 前の手順にも効く。リポジトリを取得する前は
そのフォルダが無いので、runner は bash を起動できず、手順の中身と無関係に失敗する。
workflow_dispatch だけの workflow は、実際に流すまで誰も気づけない（2026-12-24 の OTA）。
"""

import pathlib
import unittest

import yaml

WORKFLOWS = pathlib.Path(__file__).resolve().parents[2] / ".github" / "workflows"


def steps_in_missing_folder(document: dict) -> list[str]:
    found = []
    top = ((document.get("defaults") or {}).get("run") or {}).get("working-directory")
    for job_name, job in (document.get("jobs") or {}).items():
        default = ((job.get("defaults") or {}).get("run") or {}).get("working-directory", top)
        for step in job.get("steps") or []:
            if "actions/checkout" in str(step.get("uses", "")):
                break
            folder = step.get("working-directory", default)
            if "run" in step and folder not in (None, "."):
                found.append(f"{job_name}: {step.get('name')}（{folder}）")
    return found


def caches_without_install(document: dict) -> list[str]:
    """条件付きでしかインストールしないのに、setup-node の `cache: pnpm` を常に指定している job。

    インストールしなかった実行では保存するフォルダが無く、処理が終わったあとに失敗と判定される
    （2026-12-24 の db-migrate。main のキャッシュが古い間は表に出ない）。
    """
    found = []
    for job_name, job in (document.get("jobs") or {}).items():
        steps = job.get("steps") or []
        installs = [step for step in steps if "pnpm install" in str(step.get("run", ""))]
        for step in steps:
            if "actions/setup-node" not in str(step.get("uses", "")):
                continue
            if (step.get("with") or {}).get("cache") != "pnpm":
                continue
            if not any(install.get("if") in (None, step.get("if")) for install in installs):
                found.append(f"{job_name}: {step.get('name')}")
    return found


class WorkflowStepOrderTest(unittest.TestCase):
    def test_no_cache_without_install(self):
        found = {}
        for path in sorted(WORKFLOWS.glob("*.yml")):
            steps = caches_without_install(yaml.safe_load(path.read_text(encoding="utf-8")))
            if steps:
                found[path.name] = steps
        self.assertEqual({}, found, "`cache` を、インストールする条件と同じ式で切り替える")

    def test_detects_a_cache_without_install(self):
        node = {"name": "Node", "uses": "actions/setup-node@v4", "with": {"cache": "pnpm"}}
        install = {"run": "pnpm install", "if": "inputs.x"}
        job = {"jobs": {"a": {"steps": [node, install]}}}
        self.assertEqual(["a: Node"], caches_without_install(job))
        node["if"] = "inputs.x"
        self.assertEqual([], caches_without_install(job))

    def test_no_step_runs_in_a_missing_folder(self):
        found = {}
        for path in sorted(WORKFLOWS.glob("*.yml")):
            steps = steps_in_missing_folder(yaml.safe_load(path.read_text(encoding="utf-8")))
            if steps:
                found[path.name] = steps
        self.assertEqual({}, found, "checkout より前の手順に `working-directory: .` を書く")

    def test_detects_the_mistake(self):
        job = {
            "defaults": {"run": {"working-directory": "app-expo"}},
            "steps": [{"name": "検査", "run": "true"}, {"uses": "actions/checkout@v4"}, {"run": "true"}],
        }
        self.assertEqual(["deploy: 検査（app-expo）"], steps_in_missing_folder({"jobs": {"deploy": job}}))
        job["steps"][0]["working-directory"] = "."
        self.assertEqual([], steps_in_missing_folder({"jobs": {"deploy": job}}))


if __name__ == "__main__":
    unittest.main()
