import { describeAuthenticated, device, launchAppWithSession, visibleNow } from "../../fixtures/e2e";
import { DishCategoriesScreen } from "../../screens/DishCategoriesScreen";
import { ResultScreen } from "../../screens/ResultScreen";
import { SearchScreen } from "../../screens/SearchScreen";
import { adbSync } from "../../utils/adb";
import { disableNetwork, enableNetwork, isNetworkControlAvailable } from "../../utils/network";

/**
 * 🩺 一時的な計測（原因の特定後に削除する）
 *
 * reaction-rollback は、通信を停止した後 25 秒以内に失敗のスナックバーが表示されず失敗することがある。
 * 次のどれに当たるかを、実測で判別する。
 *   1. タップが届いていない（ラベルが変わらない）
 *   2. 通信の停止が完了する前にリクエストが成功している（既定のネットワークが残っている）
 *   3. リクエストが応答待ちのまま残っている（確立済みの接続に未送達のデータが残る）
 */
describeAuthenticated("計測: 通信を停止した後のいいね / 保存", () => {
	const search = new SearchScreen();
	const dishCategories = new DishCategoriesScreen();
	const result = new ResultScreen();

	/** 端末内のコマンドを実行する。計測用なので、失敗は文字列として残す */
	const read = (command: string): string => {
		try {
			return adbSync(["shell", command]).replace(/\s*\n\s*/g, "\n      ");
		} catch (error) {
			return `(取得できず: ${String(error).split("\n")[0]})`;
		}
	};

	const report = (label: string, startedAt: number): void => {
		// 接続先は公開の API なので、送受信待ちの量・状態・再送タイマーだけが必要。ループバックは除く
		console.log(
			[
				`🩺 ${label} (+${Date.now() - startedAt}ms)`,
				`    既定のネットワーク: ${read("dumpsys connectivity | grep -m 1 'Active default network'")}`,
				`    アドレス: ${read("ip -o -4 addr show | grep -v ' lo ' | awk '{print $2, $4}'")}`,
				`    接続: ${read("su 0 ss -tno state all 2>&1 | grep -v '127.0.0.1\\|\\[::1\\]\\|LISTEN' | head -n 20")}`,
			].join("\n"),
		);
	};

	afterEach(async () => {
		enableNetwork();
		await device.enableSynchronization();
	});

	for (const [index, action] of (["save", "like", "save", "like", "save", "like"] as const).entries()) {
		it(`${index + 1} 回目: ${action}`, async () => {
			await launchAppWithSession({ as: "authenticated" });
			if (!isNetworkControlAvailable()) return;
			await search.expectLoaded();
			await search.clearLocationIfPresent();
			await search.typeLocation("渋谷");
			await search.selectLocationSuggestion(0);
			await search.submit();
			await dishCategories.expectLoaded();
			await dishCategories.chooseFirstDishCategory();
			await result.expectLoaded();

			const label = () => (action === "save" ? result.saveLabel() : result.likeLabel());
			const before = await label();
			report("停止前", Date.now());

			await device.disableSynchronization();
			const startedAt = Date.now();
			disableNetwork();
			await (action === "save" ? result.save() : result.like());
			const tappedAt = Date.now();
			const afterTap = await label();
			console.log(`🩺 タップ: 停止の指示から ${tappedAt - startedAt}ms 後 / ラベル: ${before} → ${afterTap}`);
			report("タップ直後", startedAt);

			let shownAt: number | null = null;
			let reported = false;
			while (Date.now() - tappedAt < 45_000) {
				if (await visibleNow(result.snackbar, 500)) {
					shownAt = Date.now();
					break;
				}
				if (!reported && Date.now() - tappedAt > 8_000) {
					reported = true;
					report("8 秒経過", startedAt);
				}
			}
			await device.takeScreenshot(`diagnostics-${index + 1}-${action}`);
			console.log(
				`🩺 結果: スナックバーは ${shownAt === null ? "45 秒以内に表示されず" : `タップの ${shownAt - tappedAt}ms 後に表示`}` +
					` / ラベル: ${await label()}（操作前: ${before}）`,
			);
			report("終了時", startedAt);
		});
	}
});
