import type { Locator, Page, Route } from "@playwright/test";
import type { CouponList } from "@shared/contracts/coupons";
import { DAY, KEY, openGuestPages } from "../support/guestPages";
import { openGuests } from "../support/guests";
import { Ledger } from "../support/ledger";
import { insightsData } from "../support/insights";
import { openOrg } from "../support/org";
import { MENU_ID } from "../support/shop";
import { openStore } from "../support/store";
import { openSetup } from "../support/storeSetup";
import { NETWORK_NOISE } from "../support/test";
import { type Kit, SHOP, showSampleHost } from "./open";
import type { Device } from "./screens";
import type { Scene } from "./scene";

/**
 * 操作動画の場面の一覧。場面を追加・変更した場合は、このファイルだけを変更する。
 *
 * 1 本は 60 秒以内とし、超える場合は場面を分ける。長さ・説明の文・表示の問題は、書き出しの後に検査する。
 * 説明の文（say）は、直後の操作の内容を書く。画面の名称は、製品の表示と一致させる。
 */
export type Flow = {
	id: string;
	title: string;
	text: string;
	/** screens.ts の章 */
	chapter: string;
	device: Device;
	/** 再生前に表示する画面。何番目の説明の画面を使用するか */
	poster?: number;
	/** 最初の画面を開き、撮影する操作を返す。画面を開くまでは録画に含めない */
	open: (kit: Omit<Kit, "cleanup">) => Promise<(scene: Scene) => Promise<void>>;
	/** 第三者が閲覧してよい根拠。screens.ts と同じ基準で付ける */
	publicAs?: string;
};

type Options = Parameters<typeof openStore>[1];
const openAt = async (page: Page, path: string, ready: Locator, options?: Options) => {
	const store = await openStore(page, options);
	await page.goto(store.root + path);
	await ready.first().waitFor();
	return store;
};
/** 模擬の応答に無い書き込みへの応答。後から設定したものが優先されるため、画面を開いた後に呼び出す */
const answer = (page: Page, url: string, data: (route: Route) => unknown) =>
	page.route(`**/v1/business/stores/*${url}`, async (route) => {
		const body = await data(route);
		return body === undefined ? route.fallback() : route.fulfill({ json: { success: true, data: body } });
	});
const button = (at: Page | Locator, name: string | RegExp) =>
	at.getByRole("button", { name, exact: typeof name === "string" });
/** 画面の上部にある、画面の切り替え */
const tab = (page: Page, name: string) =>
	page.getByRole("navigation", { name: "関連する画面" }).getByRole("link", { name, exact: true });

export const FLOWS: readonly Flow[] = [
	{
		id: "flow-reservation-new",
		title: "予約の登録",
		text: "電話を受けながら、1 つの画面で予約を登録する。卓は自動で決まり、満席の場合は登録できる別の時刻を表示する。",
		chapter: "store",
		device: "pc",
		poster: 2,
		publicAs: "予約の登録・変更・取消",
		open: async ({ page }) => {
			await openAt(page, "/ledger", page.locator("[data-card]"));
			const form = page.getByRole("dialog", { name: "予約を登録する" });
			const result = form.getByTestId("seat-result");
			// 説明の文と画面の内容が一致しない場合に失敗とするため、配席の結果を待つ
			const placed = form.locator("[data-testid=seat-result][data-placed=true]");
			const full = form.locator("[data-testid=seat-result][data-placed=false]");
			return async (scene) => {
				await scene.start();
				scene.say("台帳の画面で「予約を登録する」を選択します");
				await scene.tap(page.getByRole("button", { name: "予約を登録する" }), { wait: placed });
				scene.say("日時と人数に合う空席へ、自動で配席します");
				await scene.zoom(result);
				scene.hold(2);
				await scene.still("配席先の卓と利用できる時間を、登録の前に確認できる。", result);
				scene.say("満席の場合は、登録できる別の時刻を表示します");
				await scene.tap(form.getByRole("button", { name: "4名", exact: true }), { wait: full });
				await scene.zoom(result);
				scene.hold(1.8);
				await scene.still("満席の場合は、理由と、登録できる別の時刻を表示する。", result);
				scene.say("提案された時刻を選択すると、その内容で配席します");
				await scene.tap(result.getByRole("button"), { wait: placed });
				scene.hold(1);
				await scene.zoom();
				scene.say("お名前と電話番号を入力して、予約を登録します");
				await scene.type(form.getByLabel("お名前"), "二階堂 早苗");
				await scene.type(form.getByLabel("電話番号"), "090-0000-4821");
				const card = page.locator("[data-card]", { hasText: "二階堂 早苗" });
				await scene.tap(form.getByRole("button", { name: "予約を登録する" }), { wait: card });
				scene.say("登録した予約は、すぐに予約台帳へ反映されます");
				await scene.zoom(card);
				scene.hold(1.8);
				await scene.still("登録した予約は、該当の卓に表示される。", card);
			};
		},
	},
	{
		id: "flow-ledger-views",
		title: "4 つの表示",
		text: "同じ予約を、リスト・タイムライン・フロア・カレンダーの 4 つの表示で確認する。",
		chapter: "store",
		device: "pc",
		poster: 2,
		publicAs: "4つの表示",
		open: async ({ page }) => {
			await openAt(page, "/ledger/list", page.getByRole("region", { name: "予約の一覧" }));
			return async (scene) => {
				await scene.start();
				scene.say("リスト：本日の予約を時刻の順に表示します");
				scene.hold(1.6);
				await scene.still("リスト：時刻の順に、お名前・人数・卓・ステータスを確認できる。");
				await scene.scroll(420);
				scene.say("タイムライン：卓と時間帯ごとに、空席を確認できます");
				await scene.tap(tab(page, "タイムライン"), { wait: page.locator("[data-card]") });
				scene.hold(1.6);
				await scene.still("タイムライン：卓ごとの空き時間と、来店中・来店前の予約を一画面で確認できる。");
				const map = page.getByRole("region", { name: /の配置図$/ });
				scene.say("フロア：店内の配置図に、現在の着席状況を表示します");
				await scene.tap(tab(page, "フロア"), { wait: map });
				scene.hold(1.6);
				await scene.still("フロア：配置図の上で、来店中の卓・次の予約・空席を確認できる。", map);
				scene.say("卓を選択すると、予約の内容と次の操作を表示します");
				const table = map.getByRole("button", { name: /^T6/ });
				await scene.tap(table);
				scene.hold(1.6);
				await page.keyboard.press("Escape");
				scene.say("カレンダー：日ごとの組数と人数を確認できます");
				await scene.tap(tab(page, "カレンダー"), { wait: page.getByRole("button", { name: /12月24日/ }) });
				scene.hold(1.4);
				await scene.still("カレンダー：1 か月の予約の状況を確認し、日付を選択して台帳を開く。");
			};
		},
	},
	{
		id: "flow-visit",
		title: "来店から退店まで",
		text: "来店の記録、卓の移動、退店の記録を、予約台帳の 1 つの画面で行う。",
		chapter: "store",
		device: "pc",
		poster: 2,
		publicAs: "予約の登録・変更・取消",
		open: async ({ page }) => {
			const store = await openAt(page, "/ledger", page.locator("[data-card]"));
			const ledger = new Ledger(page, store.root);
			const name = "Emily Carter-Montgomery";
			const card = ledger.card(name);
			const action = (label: string) => button(ledger.panel, label);
			const statusOf = (status: string) => page.locator(`[data-card][data-status=${status}]`, { hasText: name });
			return async (scene) => {
				await scene.start();
				scene.say("お客様の来店時に、台帳で予約を選択します");
				await scene.tap(card, { wait: action("お通しする") });
				await scene.zoom(ledger.panel);
				scene.hold(1.8);
				await scene.still("予約を選択すると、アレルギーを含む内容と、次の操作を表示する。", ledger.panel);
				scene.say("「お通しする」を選択すると、来店中になります");
				await scene.tap(action("お通しする"), { wait: statusOf("seated") });
				scene.hold(1.4);
				await scene.zoom();
				const to = await ledger.emptyTable();
				scene.say(`予約をドラッグすると、卓を ${to} へ移動できます`);
				const lane = (await ledger.lane(to).boundingBox())!;
				const box = (await card.boundingBox())!;
				await scene.drag(card, [box.x + 40, lane.y + 26]);
				scene.hold(1.6);
				await scene.still("来店中のお客様も、ドラッグだけで卓を移動できる。", card);
				scene.say("退店を記録すると、次のお客様を案内できます");
				await scene.tap(action("退店"), { wait: statusOf("left") });
				scene.hold(1.8);
				await scene.still("退店の記録は、台帳の色とステータスに反映される。", card);
			};
		},
	},
	{
		id: "flow-offline",
		title: "オフラインでの登録",
		text: "通信が切れている間も、来店の記録と予約の登録を続ける。接続が戻ると、操作の順に送信する。",
		chapter: "store",
		device: "pc",
		poster: 2,
		publicAs: "オフラインでの登録",
		open: async ({ page, allow }) => {
			allow(NETWORK_NOISE);
			const store = await openAt(page, "/ledger", page.locator("[data-card]"));
			const ledger = new Ledger(page, store.root);
			const name = "Emily Carter-Montgomery";
			const strip = page.getByTestId("strip-offline");
			const form = page.getByRole("dialog", { name: "予約を登録する" });
			return async (scene) => {
				await scene.start();
				store.isCut = true;
				await page.context().setOffline(true);
				scene.say("通信が切れている間に、来店を記録します");
				await scene.tap(ledger.card(name), { wait: button(ledger.panel, "お通しする") });
				await scene.tap(button(ledger.panel, "お通しする"), { wait: strip });
				scene.hold(1.6);
				await scene.still("通信が切れると、画面の上部に状態と未送信の件数を表示する。", strip);
				scene.say("電話で受けた予約も、通信が切れたまま登録できます");
				await scene.tap(button(page, "予約を登録する"), {
					wait: form.locator("[data-testid=seat-result][data-placed=true]"),
				});
				await scene.type(form.getByLabel("お名前"), "二階堂 早苗");
				await scene.type(form.getByLabel("電話番号"), "090-0000-4821");
				scene.say("残席が少ない場合は、折り返しの連絡を前提に受け付けます");
				await scene.still("残席が少ない場合は、重複を防ぐため、折り返しの連絡を前提に受け付ける。", form);
				await scene.tap(button(form, "折り返しで受け付ける").last(), { wait: ledger.card("二階堂 早苗") });
				scene.hold(1.2);
				scene.say("接続が戻ると、未送信の操作を自動で送信します");
				store.isCut = false;
				await page.context().setOffline(false);
				await scene.see(ledger.toast(/送信しました/));
				scene.hold(2);
				await scene.still("接続が戻ると、未送信の操作をまとめて送信する。", ledger.toast(/送信しました/));
			};
		},
	},
	{
		id: "flow-seating",
		title: "席割り",
		text: "自動の席割りの案と変更点を確認し、営業日の卓を確定する。",
		chapter: "store",
		device: "pc",
		poster: 1,
		publicAs: "席の自動割り当て",
		open: async ({ page }) => {
			await openAt(page, "/seating", button(page, "この席割りで締める"));
			const apply = button(page, /^この案で \d+件の卓を確定する$/);
			return async (scene) => {
				await scene.start();
				scene.say("卓が未定の予約に、割り当ての案を表示します");
				const plan = page.getByRole("list", { name: "卓が未定の予約" });
				await scene.zoom(plan, apply);
				scene.hold(1.8);
				await scene.still("空いている卓への割り当ての案を、確定する前に確認できる。", plan);
				scene.say("内容を確認して、案のとおりに卓を確定します");
				await scene.tap(apply, { wait: page.getByTestId("toast") });
				scene.hold(1.2);
				await scene.zoom();
				scene.say("「この席割りで締める」を選択すると、席割りを確定します");
				await scene.tap(button(page, "この席割りで締める"), { wait: button(page, "締めを解除する") });
				scene.hold(1.8);
				await scene.still("締めた後に変更された予約だけを、変更点として表示する。");
			};
		},
	},
	{
		id: "flow-web-stop",
		title: "ネット受付の停止",
		text: "混雑する時間帯だけ、ネット予約の受付を停止する。電話と店頭の予約は、停止中も登録できる。",
		chapter: "store",
		device: "pc",
		poster: 2,
		publicAs: "店舗の予約ページ",
		open: async ({ page }) => {
			const slots = page.getByTestId("slots");
			await openAt(page, "/availability", slots.getByText("受付中"), { ledger: "one" });
			const form = page.getByRole("dialog", { name: "ネット受付の停止" });
			return async (scene) => {
				await scene.start();
				scene.say("時間帯ごとの空席と、ネット受付の状態を確認します");
				await scene.reveal(slots, 0.2);
				scene.hold(1.6);
				scene.say("停止する時間帯を指定します");
				await scene.tap(button(page, "時間帯を指定して停止する"), { wait: form });
				await scene.zoom(form);
				scene.hold(1.6);
				await scene.still("時間帯と席種を指定して、ネット受付を停止する。", form);
				await scene.tap(button(form, "停止する"), { wait: page.getByTestId("web-stop") });
				await scene.zoom();
				scene.say("指定した時間帯は、空席の表でも停止中になります");
				await scene.reveal(slots, 0.2);
				scene.hold(1.8);
				await scene.still("停止した時間帯は、空席の表に「停止中」と表示する。", slots);
				scene.say("「解除する」を選択すると、受付を再開します");
				await scene.tap(button(page.getByTestId("web-stop"), /解除する$/), {
					wait: page.getByText("停止する時間帯は設定されていません"),
				});
				scene.hold(1.4);
			};
		},
	},
	{
		id: "flow-menu-stock",
		title: "品目の売り切れ",
		text: "売り切れの品目を 1 回の操作で変更する。「本日売り切れ」は、次の営業日に自動で解除される。",
		chapter: "store",
		device: "pc",
		poster: 1,
		publicAs: "店舗ページ",
		open: async ({ page }) => {
			const item = "焼き鳥の盛り合わせ 4";
			await openAt(page, `/menus/${MENU_ID}`, page.getByText(item, { exact: true }));
			// 画面は変更後の内容を先に表示する。応答に品目を含めない場合は、その表示を維持する
			await answer(page, "/menu-items/stock", () => ({ items: [] }));
			const soldOut = button(page, `${item}を本日売り切れにする`);
			return async (scene) => {
				await scene.start();
				scene.say("メニューの画面で、品目を検索します");
				await scene.type(page.getByRole("textbox", { name: "品目を検索" }), item);
				scene.say("「売り切れにする」を選択します");
				await scene.zoom(soldOut);
				await scene.tap(soldOut, { wait: page.getByTestId("toast") });
				scene.hold(1.4);
				await scene.still("変更した内容は、すぐに品目へ反映する。");
				await scene.zoom();
				scene.say("誤って変更した場合は、「元に戻す」を選択します");
				await scene.tap(button(page.getByTestId("toast"), "元に戻す"), { wait: soldOut });
				scene.hold(1.4);
			};
		},
	},
	{
		id: "flow-closed-day",
		title: "休業日の登録",
		text: "カレンダーで休業日を登録する。予約がある日の場合は、連絡が必要な予約を登録の前に表示する。",
		chapter: "store",
		device: "pc",
		poster: 2,
		publicAs: "店舗ページ",
		open: async ({ page }) => {
			// カレンダーに表示する予約の件数（28 組 112 名）と一致させる
			const names = ["清水 由美子", "佐々木 誠", "森 さくら", "藤田 健一", "小川 恵子", "石井 彩香", "吉田 健一"];
			const reservations = Array.from({ length: 28 }, (_, index) => ({
				id: String(index),
				serviceDate: "2026-12-25",
				startMs: Date.parse("2026-12-25T17:00:00+09:00") + Math.floor(index / 4) * 30 * 60_000,
				partySize: 4,
				guestName: names[index % names.length]!,
				phoneTail: String(4001 + index),
				status: "confirmed" as const,
			}));
			const impact = { count: reservations.length, covers: 112, reservations };
			await openSetup(page, { kind: "full", answers: { "POST /special-days/impact": impact } });
			await page.goto(`${SHOP}/page/calendar`);
			const day = page.getByRole("button", { name: /^12月25日/ });
			await day.first().waitFor();
			const sheet = page.getByRole("dialog");
			return async (scene) => {
				await scene.start();
				scene.say("カレンダーで、休業する日付を選択します");
				await scene.tap(day, { wait: sheet });
				await scene.zoom(sheet);
				scene.hold(1.4);
				await scene.still("休業・営業時間の変更・ネット予約の停止から選択する。", sheet);
				scene.say("お客様に表示する理由を入力して、保存します");
				await scene.type(sheet.getByLabel(/^お客様に表示する理由/), "設備点検のため");
				await scene.tap(button(sheet, "保存する"), { wait: page.getByText(/^清水 由美子/) });
				scene.say("予約がある場合は、連絡が必要なお客様を先に表示します");
				scene.hold(2.2);
				await scene.still("登録の前に、影響する予約を確認できる。", page.getByRole("dialog").last());
			};
		},
	},
	{
		id: "flow-guest",
		title: "顧客情報の確認",
		text: "お名前または電話番号で顧客を検索し、アレルギー・来店の履歴・申し送りを確認する。",
		chapter: "store",
		device: "pc",
		poster: 2,
		publicAs: "顧客情報",
		open: async ({ page }) => {
			await openGuests(page, { kind: "many" });
			await page.goto(`${SHOP}/guests`);
			const row = page.getByRole("button", { name: /^清水 由美 様/ });
			await row.filter({ visible: true }).first().waitFor();
			return async (scene) => {
				await scene.start();
				scene.say("お名前・フリガナ・電話番号の下 4 桁で検索します");
				await scene.type(page.getByRole("search").getByRole("textbox"), "清水");
				scene.say("顧客を選択すると、来店の履歴と注意事項を表示します");
				await scene.tap(row.filter({ visible: true }), { wait: page.getByText("同じ方の可能性がある顧客") });
				scene.hold(1.8);
				await scene.still("アレルギーと接客メモを、画面の上部で確認できる。");
				scene.say("来店ごとの卓・コース・会計額も確認できます");
				await scene.reveal(page.getByRole("heading", { name: "来店と予約" }), 0.12);
				scene.hold(1.8);
				await scene.still("来店の履歴：日時・人数・卓・ステータスを、来店ごとに確認できる。");
			};
		},
	},
	{
		id: "flow-analytics",
		title: "予約と来店の分析",
		text: "週間レポートで前週からの増減を確認し、予約の分析で曜日・時間帯ごとの内訳を確認する。",
		chapter: "store",
		device: "pc",
		poster: 1,
		publicAs: "予約と来店の分析",
		open: async ({ page }) => {
			await openAt(page, "/analytics", page.getByRole("heading", { name: "週間レポート" }));
			return async (scene) => {
				await scene.start();
				scene.say("週間レポート：先週の実績と、前週からの増減を確認します");
				scene.hold(1.8);
				await scene.still("週間レポート：来店人数・予約・キャンセルの増減と、次に行う対応を表示する。");
				await scene.scroll(420);
				scene.hold(1);
				scene.say("予約の分析：期間を選択して、実績を確認します");
				await scene.tap(tab(page, "予約の分析"), { wait: page.getByText("この期間の実績") });
				scene.hold(1.6);
				await scene.still("予約の分析：予約・来店・キャンセル・お断りの件数を、前の期間と比較する。");
				const grid = page.getByRole("heading", { name: "曜日と時間帯" });
				scene.say("曜日と時間帯ごとに、混雑とお断りの状況を確認します");
				await scene.reveal(grid, 0.12);
				await scene.tap(page.getByRole("radio", { name: "お断りした組数" }));
				scene.hold(1.8);
				await scene.still("曜日と時間帯：色の濃さで、混雑する時間帯を確認できる。");
			};
		},
	},
	{
		id: "flow-coupon",
		title: "クーポンの作成",
		text: "割引の内容・利用条件・期間を入力して、クーポンを公開する。",
		chapter: "store",
		device: "pc",
		poster: 2,
		publicAs: "クーポン",
		open: async ({ page }) => {
			await openAt(page, "/coupons", button(page, "クーポンを作成"));
			let list = insightsData("many", "/coupons") as CouponList;
			await answer(page, "/coupons", (route) => {
				if (route.request().method() === "GET") return list;
				const created = { ...list.coupons[1]!, ...route.request().postDataJSON(), state: "active" };
				list = { ...list, coupons: [created, ...list.coupons] };
				return null;
			});
			const sheet = page.getByRole("dialog", { name: "クーポンを作成" });
			const title = "平日のご予約で会計を割引";
			return async (scene) => {
				await scene.start();
				scene.say("「クーポンを作成」を選択します");
				await scene.tap(button(page, "クーポンを作成"), { wait: sheet });
				await scene.zoom(sheet);
				scene.say("クーポン名と、割引の内容を入力します");
				await scene.type(sheet.getByLabel(/^クーポン名/), title);
				await scene.tap(sheet.getByText("会計から一定の割合を割引"));
				await scene.type(sheet.getByLabel(/^割引率/), "10");
				await scene.still("無料の提供・定額の割引・一定の割合の割引から選択する。", sheet);
				scene.say("対象のお客様・再利用の条件・期間を指定します");
				await scene.tap(sheet.getByText("30日後から", { exact: true }));
				const preview = sheet.getByText("来店客への表示");
				await scene.reveal(preview, 0.5);
				scene.hold(1.6);
				await scene.still("お客様への表示を、公開の前に確認できる。", sheet);
				await scene.tap(button(sheet, "作成して公開"), { wait: button(page, title) });
				await scene.zoom();
				scene.say("公開したクーポンは、一覧で状態を確認できます");
				scene.hold(1.8);
				await scene.still("一覧で、公開中・開始前・停止中・終了の状態を確認できる。");
			};
		},
	},
	{
		id: "flow-invite",
		title: "メンバーの招待",
		text: "役割と担当する店舗を指定して、メンバーを招待する。",
		chapter: "store",
		device: "pc",
		poster: 1,
		publicAs: "権限と共用端末",
		open: async ({ page }) => {
			await showSampleHost(page);
			await openOrg(page);
			await page.goto("/app/org/members");
			await button(page, "メンバーを招待する").first().waitFor();
			const sheet = page.getByRole("dialog");
			return async (scene) => {
				await scene.start();
				scene.say("会社の設定で「メンバーを招待する」を選択します");
				await scene.tap(button(page, "メンバーを招待する"), { wait: sheet });
				await scene.zoom(sheet);
				scene.say("お名前・メールアドレス・役割・店舗を指定します");
				await scene.type(sheet.getByLabel("名前"), "朝倉 すみれ");
				await scene.type(sheet.getByLabel("メールアドレス", { exact: true }), "sumire@example.com");
				await scene.still("役割ごとに、操作できる範囲が決まる。", sheet);
				scene.say("作成した招待リンクを、本人へ送付します");
				await scene.tap(button(sheet, "招待リンクを作成する"), {
					wait: sheet.getByLabel("招待リンク", { exact: true }),
				});
				scene.hold(1.8);
				await scene.still("招待リンクから参加すると、指定した役割で利用を開始できる。", sheet);
			};
		},
	},
	{
		id: "flow-guest-booking",
		title: "お客様の予約（店舗の予約ページ）",
		text: "アプリを利用しないお客様が、店舗の予約ページで日時と人数を選択し、予約を確定する。",
		chapter: "guest",
		device: "phone",
		poster: 1,
		publicAs: "店舗の予約ページ",
		open: async ({ page }) => {
			const booked = {
				childCount: 0,
				seatType: null,
				courses: [],
				guestName: "見本 花子",
				request: null,
				allergies: ["えび"],
				occasion: null,
			};
			await openGuestPages(page, { booked });
			await page.goto(`/r/${KEY}?date=${DAY}&party=2`);
			await button(page, /^19:00/)
				.first()
				.waitFor();
			return async (scene) => {
				await scene.start();
				scene.say("人数・日付・時刻を選択します");
				scene.hold(0.8);
				await scene.still("空席のある時刻だけを選択できる。");
				await scene.tap(button(page, /^19:00/), { wait: page.getByText(/お席を確保しています/) });
				scene.say("入力が終わるまで、お席を確保します");
				scene.hold(1.4);
				await scene.still("コースと席の種類を選択する。入力の間は、席を確保する。");
				await scene.tap(button(page, "次へ"), { wait: page.getByLabel(/^お名前/) });
				scene.say("お名前と連絡先を入力します");
				await scene.type(page.getByLabel(/^お名前/), booked.guestName);
				await scene.type(page.getByLabel(/^電話番号/), "090-0000-0001");
				scene.say("店舗からの質問に回答します");
				await scene.tap(page.getByText("いいえ", { exact: true }));
				await scene.tap(button(page, "えび"));
				await scene.still("アレルギーなどの回答は、予約台帳に表示される。");
				scene.say("予約を確定します");
				await scene.tap(button(page, "この内容で予約する"), { wait: page.getByText("予約が確定しました") });
				scene.hold(2);
				await scene.still("確認ページから、変更とキャンセルの手続きができる。");
			};
		},
	},
];
