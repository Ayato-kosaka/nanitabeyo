import { join } from "node:path";
import { test } from "../support/test";
import { inspect, settle } from "./page-state";
import { OUT } from "./out-dir";
import { isPicked } from "./plan";
import { useSampleData } from "./sample";
import { CHAPTERS, type Device } from "./screens";

for (const chapter of CHAPTERS) {
	for (const shot of chapter.groups.flatMap((group) => group.shots).filter(isPicked)) {
		test(`${chapter.name} / ${shot.title}（${shot.id}）`, async ({ page, guard }, { project }) => {
			const device = project.name as Device;
			test.skip(!(shot.on ?? ["pc", "phone"]).includes(device), "この大きさは一覧の対象外");
			const cleanups: (() => void)[] = [];
			try {
				useSampleData(page);
				await shot.open.run({ page, allow: guard.allow, cleanup: (work) => cleanups.push(work) });
				await settle(page);
				await page.screenshot({
					path: join(OUT, "img", `${shot.id}-${device}.jpg`),
					type: "jpeg",
					quality: 84,
					animations: "disabled",
				});
				const problems = await inspect(page);
				if (problems.length > 0) throw new Error(problems.join("、"));
			} finally {
				for (const work of cleanups) work();
			}
		});
	}
}
