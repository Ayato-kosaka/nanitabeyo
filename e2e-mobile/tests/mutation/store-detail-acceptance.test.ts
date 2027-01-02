import {
	by,
	describeMutation,
	device,
	element,
	existsNow,
	launchAppWithSession,
	localeDeepLink,
	tapWhenPresent,
	tapWhenVisible,
	waitUntilExists,
	waitUntilVisible,
} from "../../fixtures/e2e";
import { RestaurantDetailScreen } from "../../screens/RestaurantDetailScreen";
import { EXTERNAL_EMBED_YOUTUBE_BOT_CHECKED_URL } from "../../utils/externalEmbedImport";
import { readSessionFromEnv } from "../../utils/sessionEnv";
import { enableAndroidSoftKeyboard, expectSoftKeyboardShown } from "../../utils/softKeyboard";

/**
 * 店の詳細の通し: 営業時間 → 「この情報が違う」の報告 → 投稿を開いて再生 → 戻る（#1933 / #1666）@mutation
 *
 *     scope=mutation + test_filter=store-detail-acceptance + record_videos=true
 *
 * dev DB への影響: `restaurant_reports` に 1 行（同じ利用者・店・項目は一意なので、
 * 何度流しても増えない）。投稿は dev に既にあるものを読むだけ。
 *
 * `ensureExternalEmbedImported` は使わない。再生できない投稿も一覧に出ることを前提にしており、
 * API がその投稿を一覧から除くようになった（#1798）ため、準備の段階で必ず失敗する。
 */
const DEV_RESTAURANT_WITH_HOURS = "000745eb-de1e-4cb8-be06-c466a05e0de5";
/** 再生できる取り込み済みの投稿が並ぶ dev の店（`utils/externalEmbedImport.ts` の既定の店と同じ） */
const DEV_RESTAURANT_WITH_POSTS = "5a9c5c91-0274-476a-bb32-9234dbb62378";
/** 実測で最長 34 秒（`my-dishes-grid-feed-concurrent-playback.test.ts` の表）なので 45 秒待つ */
const PLAYBACK_TIMEOUT_MS = 45_000;
const PROVIDERS = ["instagram", "tiktok", "youtube"] as const;
/** 1 つの投稿が再生できないことを «アプリが壊れた» と読み違えないよう、開いてみる投稿の数 */
const MAX_POSTS = 3;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describeMutation("店の詳細の通し @mutation", () => {
	const detail = new RestaurantDetailScreen();
	/** 一覧の何番目を開くか。試験環境で再生できないと分かっている投稿を除いた順番 */
	let playableIndexes: number[] = [];

	beforeAll(async () => {
		const session = readSessionFromEnv("authenticated");
		if (!session) throw new Error("認証済みセッションがありません。");
		const base = process.env.EXPO_PUBLIC_BACKEND_BASE_URL?.replace(/\/+$/, "");
		if (!base) throw new Error("EXPO_PUBLIC_BACKEND_BASE_URL がありません。");
		// 素材が無いことを «アプリが壊れた» と読み違えないよう、画面を開く前に API で確かめる
		const read = async (path: string) => {
			const response = await fetch(`${base}/v1/restaurants/${path}`, {
				headers: { Authorization: `Bearer ${session.accessToken}` },
				signal: AbortSignal.timeout(60_000),
			});
			if (!response.ok) throw new Error(`素材の確認に失敗しました: ${path} status=${response.status}`);
			return (await response.json()) as {
				data?: {
					days?: unknown[];
					cards?: { cover: { dishMediaId: string } }[];
					data?: { dish_media?: { id: string; externalEmbed?: { canonicalUrl?: string } | null } }[];
				};
			};
		};
		const hours = await read(`${DEV_RESTAURANT_WITH_HOURS}/opening-hours`);
		if (!hours.data?.days?.length) throw new Error("dev の店に営業時間がありません。店を選び直してください。");
		const posts = await read(`${DEV_RESTAURANT_WITH_POSTS}/dish-media?languageTag=ja-JP`);
		if (!posts.data?.data?.length) throw new Error("dev の店に投稿がありません。店を選び直してください。");
		// 試験環境（データセンターの IP）では YouTube がログインを求めることがある投稿は、開く対象から外す
		const excluded = EXTERNAL_EMBED_YOUTUBE_BOT_CHECKED_URL.split("/").pop()!;
		const playableIds = posts.data.data.flatMap(({ dish_media }) => {
			const url = dish_media?.externalEmbed?.canonicalUrl;
			return dish_media && url && !url.includes(excluded) ? [dish_media.id] : [];
		});
		// #2404 一覧は料理ごとの 1 枚。表紙が再生できる投稿の料理を開く
		const dishes = await read(`${DEV_RESTAURANT_WITH_POSTS}/dishes?lang=ja`);
		playableIndexes = (dishes.data?.cards ?? []).flatMap(({ cover }, index) =>
			playableIds.includes(cover.dishMediaId) ? [index] : [],
		);
		if (!playableIndexes.length) throw new Error("dev の店に、再生を確かめられる投稿がありません。");
		enableAndroidSoftKeyboard();
	});

	it("営業時間を見て、情報の間違いを報告できる（キーボードで送信ボタンが隠れない）", async () => {
		await launchAppWithSession({
			as: "authenticated",
			url: localeDeepLink(`restaurant/${DEV_RESTAURANT_WITH_HOURS}`),
			waitForReady: false,
		});
		await detail.expectOpened();
		await waitUntilVisible(by.id("restaurant-opening-hours"));
		await tapWhenVisible(by.id("restaurant-opening-hours-toggle"));
		await pause(1_500);
		await tapWhenVisible(by.id("restaurant-opening-hours-toggle"));

		await tapWhenVisible(by.id("restaurant-detail-report-button"));
		await waitUntilVisible(by.id("restaurant-report-field-opening_hours"));
		// シートが下から出る途中でも «見えている» と判定される。止まる前に押すと、項目が選ばれない（iOS で実測）
		await pause(1_000);
		await tapWhenVisible(by.id("restaurant-report-field-opening_hours"));
		await waitUntilVisible(by.id("restaurant-report-value-input"));
		await element(by.id("restaurant-report-value-input")).tap();
		await pause(1_500);
		expectSoftKeyboardShown(() => "ソフトウェアキーボードが出ていないため、隠れないことを確かめられない。");
		// キーボードが出ている状態で、入力欄と送信ボタンの両方が見えていること
		await waitUntilVisible(by.id("restaurant-report-value-input"), 5_000);
		await waitUntilVisible(by.id("restaurant-report-submit"), 5_000);
		await device.takeScreenshot("report-with-keyboard");

		await element(by.id("restaurant-report-value-input")).replaceText("E2E: 日曜も 11:00-15:00 で営業");
		await tapWhenVisible(by.id("restaurant-report-submit"));
		await waitUntilVisible(by.id("restaurant-report-accepted"));
		await pause(1_000);
		await tapWhenVisible(by.id("restaurant-report-accepted-close"));
		await detail.expectOpened();
	});

	it("店の詳細から投稿を開いて再生し、閉じると店の詳細へ戻る", async () => {
		await launchAppWithSession({
			as: "authenticated",
			url: localeDeepLink(`restaurant/${DEV_RESTAURANT_WITH_POSTS}`),
			waitForReady: false,
		});
		await detail.expectOpened();
		await waitUntilExists(by.id("restaurant-review-tile"), undefined, 0);
		// 埋め込みの再生中はアプリが «暇» にならないので、開く前に同期を切る（external-embed-feed と同じ理由）
		await device.disableSynchronization();
		let playing: string | undefined;
		for (const index of playableIndexes.slice(0, MAX_POSTS)) {
			await tapWhenPresent(by.id("restaurant-review-tile"), 25_000, index);
			if (!(await existsNow(by.id("restaurant-feed-screen"), 30_000))) {
				throw new Error(`${index + 1} 番目の投稿の画面が開かない。`);
			}
			const startedAt = Date.now();
			while (!playing && Date.now() - startedAt < PLAYBACK_TIMEOUT_MS) {
				for (const provider of PROVIDERS) {
					if (await existsNow(by.id(`external-embed-playing-${provider}`), 1_000, 0)) playing = provider;
				}
			}
			await device.takeScreenshot(`feed-${index + 1}-${playing ?? "not-playing"}`);
			if (playing) await pause(4_000);
			await tapWhenPresent(by.id("restaurant-feed-close-button"));
			await detail.expectOpened();
			if (playing) break;
		}
		if (!playing) throw new Error("投稿の画面は開いたが、どの投稿も再生が始まらない。");
		await device.enableSynchronization();
	});
});
