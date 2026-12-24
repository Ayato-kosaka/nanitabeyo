import { describeAuthenticated, device, launchAppWithSession, visibleNow } from "../../fixtures/e2e";
import { DishCategoriesScreen } from "../../screens/DishCategoriesScreen";
import { ResultScreen } from "../../screens/ResultScreen";
import { SearchScreen } from "../../screens/SearchScreen";
import { adbSync } from "../../utils/adb";
import {
	connectViaWifiOnly,
	disableNetwork,
	enableNetwork,
	isNetworkControlAvailable,
	readDefaultNetwork,
} from "../../utils/network";
import { waitUntil } from "../../utils/waits";

/**
 * 🩺 一時的な計測（原因の特定後に削除する）
 *
 * 通信を停止した後のリクエストが応答待ちになる条件を、アプリが API へ接続した経路だけを変えて比較する。
 *   - mobile: モバイルデータだけで起動する（Wi-Fi の復旧前に起動した場合の再現）
 *   - wifi:   `connectViaWifiOnly()` の後に起動する（修正後の手順）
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

	/** 確立済みの接続だけを出力する（端末内の通信は除く） */
	const connections = (): string => read("su 0 ss -tno state established | grep -v '127.0.0.1' | grep '10.0.2.'");

	afterEach(async () => {
		// 応答待ちの書き込みが、通信の再開後に開発環境へ送信されることを防ぐ
		read("su 0 ss -K src 10.0.2.15");
		enableNetwork();
		await device.enableSynchronization();
	});

	for (const [route, action] of [
		["mobile", "save"],
		["wifi", "save"],
		["mobile", "like"],
		["wifi", "like"],
		["mobile", "save"],
		["wifi", "save"],
	] as const) {
		it(`${route}: ${action}`, async () => {
			if (!isNetworkControlAvailable()) return;
			console.log(
				`🩺 ネットワークの一覧: ${read("dumpsys connectivity | grep -E 'Active default network|NetworkAgentInfo[{]' | cut -c 1-150")}`,
			);
			if (route === "wifi") {
				await connectViaWifiOnly();
			} else {
				adbSync(["shell", "svc", "data", "enable"]);
				adbSync(["shell", "svc", "wifi", "disable"]);
				await waitUntil(async () => readDefaultNetwork() === "other", { description: "モバイルデータへの切り替え" });
			}

			await launchAppWithSession({ as: "authenticated" });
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
			await device.disableSynchronization();
			console.log(`🩺 [${route}/${action}] 停止前: ${readDefaultNetwork()}\n      ${connections()}`);
			await disableNetwork();
			console.log(`🩺 [${route}/${action}] 停止後: ${readDefaultNetwork()}\n      ${connections()}`);

			await (action === "save" ? result.save() : result.like());
			const tappedAt = Date.now();
			const afterTap = await label();
			console.log(`🩺 [${route}/${action}] タップ直後のラベル: ${before} → ${afterTap}\n      ${connections()}`);

			let elapsed: number | null = null;
			while (elapsed === null && Date.now() - tappedAt < 45_000) {
				if (await visibleNow(result.snackbar, 500)) elapsed = Date.now() - tappedAt;
			}
			console.log(
				`🩺 [${route}/${action}] 結果: スナックバー=${elapsed === null ? "45 秒以内に表示されず" : `${elapsed}ms`}` +
					` / ラベル=${await label()}（操作前: ${before}）`,
			);
		});
	}
});
