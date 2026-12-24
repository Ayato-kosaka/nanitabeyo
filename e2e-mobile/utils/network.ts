import { device } from "detox";

import { adbSync } from "./adb";
import { waitUntil } from "./waits";

/**
 * 📵 端末のネットワークを一時的に落とすヘルパ（Android エミュレータ専用）
 *
 * ## なぜ必要か（#1501 / DAT-01）
 * 「API が失敗したときに楽観更新をロールバックする」ことを検証するには、
 * **API を失敗させる手段**が要る。e2e-web は `page.route()` でリクエストを差し替えられるが、
 * **Detox には `page.route()` に相当する仕組みが無い**
 * （tests/mutation/review-submit-loading.test.ts の「web 側とのカバレッジ差」に同じ記述がある）。
 * app-expo 側の E2E フック（`lib/e2e/`）にもネットワークを差し替えるものは存在しない。
 *
 * そこで **端末側の通信そのものを落とす**。これならアプリにテスト専用の分岐を足さずに済み、
 * `useAPICall` から見れば通常のネットワークエラーと区別が付かないので、
 * 検証したい catch 経路をそのまま通せる。
 *
 * ## ⚠️ `device.setURLBlacklist` は使えない
 * あれは **Detox の同期機構（idle 判定）から特定 URL を除外する**だけで、
 * リクエストをブロックしない。呼んでも API は普通に成功する。
 *
 * ## ⚠️ Android 専用である
 * iOS シミュレータには通信を落とす公式手段が無い（`device.setStatusBar` は見た目だけ）。
 * iOS では {@link isNetworkControlAvailable} が false を返すので、
 * 呼び出し側は spec ごと skip すること（黙って通信ありのまま走らせると
 * 「テストは緑だが検証内容が嘘」になる）。
 *
 * ## ⚠️ 必ず戻すこと
 * 落としたまま次の spec へ持ち越すと、後続が軒並みネットワークエラーで落ちる。
 * 呼び出し側は `afterEach` で必ず {@link enableNetwork} を呼ぶこと。
 * Detox 自身とアプリの通信は adb 経由のループバックなので、
 * `svc wifi/data disable` の影響を受けない（= 落としても操作は続けられる）。
 */

/** ネットワーク制御が使えるか（= Android で、かつ adb が動くか） */
export function isNetworkControlAvailable(): boolean {
	if (device.getPlatform() !== "android") return false;
	try {
		adb(["shell", "echo", "ok"]);
		return true;
	} catch {
		return false;
	}
}

/** 端末の既定のネットワーク。`none` = 接続なし、`other` = Wi-Fi 以外（エミュレータではモバイルデータ） */
type DefaultNetwork = "none" | "wifi" | "other";

/**
 * 端末の既定のネットワークを読む。
 *
 * @失敗時 `dumpsys connectivity` の出力を解釈できない場合は例外を投げる（«接続なし» と取り違えないため）
 */
function readDefaultNetwork(): DefaultNetwork {
	const line = adb(["shell", "dumpsys connectivity | grep -m 1 'Active default network'"]);
	const id = /Active default network:\s*(none|\d+)/.exec(line)?.[1];
	if (!id) throw new Error(`既定のネットワークを読めませんでした: ${line || "(出力なし)"}`);
	if (id === "none") return "none";
	const agent = adb(["shell", `dumpsys connectivity | grep -m 1 'NetworkAgentInfo{network{${id}}'`]);
	return /\bWIFI\b/.test(agent) ? "wifi" : "other";
}

/**
 * 端末の通信を Wi-Fi だけにする。**アプリを起動する前に呼ぶ。**
 *
 * #1501 【設計】{@link disableNetwork} の後にリクエストが即座に失敗するのは、アプリの接続が
 * Wi-Fi 上にある場合だけである。Wi-Fi を停止すると端末のアドレスが削除され、接続は切断される。
 * 一方、エミュレータのモバイルデータ（eth0）は、停止した後もアドレスが残り、確立済みの接続が
 * 維持される。アプリがその接続を再利用すると、リクエストは送信待ちのまま残り、
 * `useAPICall` の上限（`API_CALL_TIMEOUT_MS` = 30 秒）まで失敗しない。
 *
 * 通信を停止してから失敗の通知が表示されるまでの実測（run 51676330747、各 3 回）:
 *
 * | アプリを起動したときの接続 | タップから通知まで |
 * | --- | --- |
 * | モバイルデータ | 29.5〜29.9 秒 |
 * | Wi-Fi | 0.07〜0.08 秒 |
 *
 * Wi-Fi はモバイルデータより復旧が遅いため、{@link enableNetwork} の直後に起動したアプリは
 * モバイルデータで API へ接続することがある。これを防ぐため、モバイルデータを停止したうえで
 * Wi-Fi が既定のネットワークになるまで待つ。
 *
 * @失敗時 Wi-Fi が既定のネットワークにならない場合は例外を投げる
 */
export async function connectViaWifiOnly(): Promise<void> {
	adb(["shell", "svc", "data", "disable"]);
	adb(["shell", "svc", "wifi", "enable"]);
	await waitUntil(async () => readDefaultNetwork() === "wifi", {
		description: "Wi-Fi が端末の既定のネットワークになること",
	});
}

/**
 * 端末の Wi-Fi / モバイルデータを停止し、**既定のネットワークが無くなるまで待つ**。
 *
 * 以降の HTTP リクエストが即座に失敗するのは、アプリを {@link connectViaWifiOnly} の後に
 * 起動した場合だけである（理由はそちらに記載）。
 *
 * モバイルデータを先に停止する。Wi-Fi を先に停止すると、モバイルデータへ一時的に切り替わり、
 * その間に確立された接続が停止後も残る（run 51671140978 で実測）。
 *
 * @失敗時 停止できない場合は例外を投げる。
 *   「落とせなかったのに落ちたつもりで検証する」と嘘の緑になるため、握り潰さない
 */
export async function disableNetwork(): Promise<void> {
	adb(["shell", "svc", "data", "disable"]);
	adb(["shell", "svc", "wifi", "disable"]);
	await waitUntil(async () => readDefaultNetwork() === "none", {
		description: "端末の既定のネットワークが無くなること",
	});
}

/**
 * 端末の Wi-Fi / モバイルデータを戻す。
 *
 * 後片付け用なので **例外を投げない**（テスト本体の失敗を後始末の失敗で隠さない）。
 * 戻せなかった場合は警告を出す。
 *
 * @returns 戻せたら true
 */
export function enableNetwork(): boolean {
	try {
		adb(["shell", "svc", "wifi", "enable"]);
		adb(["shell", "svc", "data", "enable"]);
		return true;
	} catch (error) {
		console.warn(
			[
				"⚠️ 端末のネットワークを元に戻せませんでした。後続の spec がネットワークエラーで落ちる可能性があります。",
				"  手動で戻す場合: adb shell svc wifi enable && adb shell svc data enable",
				`  原因: ${String(error)}`,
			].join("\n"),
		);
		return false;
	}
}

/**
 * 現在の Detox デバイスに対して adb コマンドを実行する（utils/locale.ts と同じ実装）。
 *
 * @param args adb のサブコマンド（`-s <deviceId>` は自動で前置する）
 * @失敗時 adb が見つからない / コマンドが失敗した場合は例外を投げる
 */
function adb(args: string[]): string {
	// #1579 実体は上限付きの adbSync。**ここで execFileSync を直に呼ばないこと**
	return adbSync(args);
}
