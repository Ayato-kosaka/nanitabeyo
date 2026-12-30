import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "../support/test";
import { FLOWS } from "./flows";
import { OUT } from "./out-dir";
import { isPicked } from "./plan";
import { useSampleData } from "./sample";
import { Scene } from "./scene";

const VIEWPORT = { pc: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };

for (const flow of FLOWS.filter(isPicked)) {
	test.describe(() => {
		const isPhone = flow.device === "phone";
		test.use({ viewport: VIEWPORT[flow.device], hasTouch: isPhone, isMobile: isPhone, deviceScaleFactor: 2 });
		test(`操作動画 / ${flow.title}（${flow.id}）`, async ({ page, guard }) => {
			const work = join(OUT, "work", flow.id);
			rmSync(work, { recursive: true, force: true });
			useSampleData(page);
			const play = await flow.open({ page, allow: guard.allow });
			const scene = new Scene(page, flow.device, work);
			await play(scene);
			const { id, device, poster = 0 } = flow;
			const file = scene.save({ id, device, poster, out: join(OUT, "video") });
			execFileSync("python3", [join(__dirname, "compose.py"), file], { stdio: ["ignore", "inherit", "pipe"] });
			rmSync(work, { recursive: true });
		});
	});
}
