import type { Locator, Page, Route } from "@playwright/test";
import { DAY, KEY, openGuestPages } from "../support/guestPages";
import { openGuests } from "../support/guests";
import { Ledger } from "../support/ledger";
import { openOrg } from "../support/org";
import { openStore } from "../support/store";
import { NETWORK_NOISE } from "../support/test";
import { calendarOf, openSetup } from "../support/storeSetup";
import { type Kit, SHOP, showSampleHost } from "./open";
import { openSampleDishes, sampleCoupons, sampleLedger } from "./sample";
import type { Device } from "./screens";
import type { Scene } from "./scene";
import { SETUP_FLOWS } from "./setup-flows";

/**
 * 操作動画の場面の一覧。店舗の業務の順に並べる。場面を追加・変更した場合は、このファイルと setup-flows.ts を変更する。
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
	const store = await openStore(page, { ledger: sampleLedger(), ...options });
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
	SETUP_FLOWS.signUp,
	{
		id: "flow-invite",
		title: "メンバーの招待と権限",
		text: "役割と担当する店舗を指定して、メンバーを招待する。役割ごとの操作の範囲は、一覧で変更できる。",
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
				await scene.zoom(sheet.getByLabel("名前"), sheet.getByRole("combobox", { name: "担当する店舗" }));
				scene.say("お名前・メールアドレス・役割・店舗を指定します");
				await scene.type(sheet.getByLabel("名前"), "水野 晴香");
				await scene.type(sheet.getByLabel("メールアドレス", { exact: true }), "haruka@example.com");
				const store = sheet.getByRole("combobox", { name: "担当する店舗" });
				await scene.select(store, "灯り 梅田");
				scene.hold(0.6);
				await scene.still("役割ごとに、操作できる範囲が決まる。", sheet);
				await scene.zoom();
				scene.say("招待リンクは、入力したメールアドレスへ送信されます");
				const link = sheet.getByLabel("招待リンク", { exact: true });
				await scene.tap(button(sheet, "招待リンクを作成する"), { wait: link });
				await scene.zoom(link, button(sheet, "リンクをコピーする"));
				scene.hold(1.8);
				await scene.still("招待リンクから参加すると、指定した役割で利用を開始できる。", sheet);
				await scene.zoom();
				const invited = page.getByText("水野 晴香").filter({ visible: true });
				await scene.tap(button(sheet, "閉じる").last(), { wait: invited });
				scene.say("招待した人は、一覧に「招待中」と表示されます");
				await scene.reveal(invited, 0.5);
				await scene.zoom(invited);
				scene.hold(2.4);
				await scene.still("参加するまでの間は「招待中」と表示し、再送信と取り消しができる。", invited);
				await scene.zoom();
				scene.say("役割ごとに、操作できる範囲を設定できます");
				await scene.tap(tab(page, "役割"), { wait: page.getByText("予約と台帳").first() });
				scene.hold(2.2);
				await scene.still("役割：オーナー・店長・スタッフなどの役割ごとに、操作の範囲を変更できる。");
			};
		},
	},
	SETUP_FLOWS.storeSetup,
	SETUP_FLOWS.floorSetup,
	SETUP_FLOWS.dishNew,
	{
		id: "flow-menu-stock",
		title: "料理の売り切れ",
		text: "売り切れの料理を 1 回の操作で変更する。「本日売り切れ」は、次の営業日に自動で解除される。",
		chapter: "store",
		device: "pc",
		poster: 1,
		publicAs: "店舗ページ",
		open: async ({ page }) => {
			const item = "寄せ鍋";
			await openStore(page, { ledger: sampleLedger() });
			await openSampleDishes(page);
			await page.goto(`${SHOP}/menus`);
			await button(page, `${item}を編集する`).first().waitFor();
			const soldOut = button(page, `${item}を本日売り切れにする`);
			return async (scene) => {
				await scene.start();
				scene.say("売り切れになった料理の「売り切れにする」を選択します");
				scene.hold(0.8);
				await scene.zoom(button(page, `${item}を編集する`).first(), soldOut);
				scene.hold(1);
				await scene.tap(soldOut, { wait: page.getByTestId("toast") });
				scene.say("「本日売り切れ」は、次の営業日に自動で解除されます");
				scene.hold(2.4);
				await scene.still("変更した内容は、すぐに料理の一覧へ反映する。");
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
			// カレンダーに表示する予約の件数（28 組 84 名）と一致させる
			const names = ["清水 由美子", "佐々木 誠", "森 さくら", "藤田 健一", "小川 恵子", "石井 彩香", "吉田 健一"];
			const reservations = Array.from({ length: 28 }, (_, index) => ({
				id: String(index),
				serviceDate: "2026-12-25",
				startMs: Date.parse("2026-12-25T17:00:00+09:00") + Math.floor(index / 4) * 30 * 60_000,
				partySize: [2, 4, 3, 2, 4, 3, 3][index % 7]!,
				guestName: names[index % names.length]!,
				phoneTail: String(4001 + index),
				status: "confirmed" as const,
			}));
			const impact = { count: reservations.length, covers: 84, reservations };
			await openSetup(page, { kind: "full", answers: { "POST /special-days/impact": impact } });
			// 保存した後は、カレンダーに休業日を表示する
			let isSaved = false;
			const closedOn = "2026-12-25";
			await page.route(/\/special-days(\?.*)?$/, (route) => {
				const request = route.request();
				if (request.method() === "POST") {
					isSaved = true;
					return route.fulfill({ json: { success: true, data: { ids: ["closed"] } } });
				}
				if (request.method() !== "GET" || !isSaved) return route.fallback();
				const { searchParams } = new URL(request.url());
				const calendar = calendarOf("full", searchParams.get("from")!, searchParams.get("to")!);
				const [entry] = calendar.entries;
				const data = {
					...calendar,
					days: calendar.days.map((day) => (day.date === closedOn ? { ...day, hours: [], isChanged: true } : day)),
					entries: [
						{
							...entry!,
							id: "closed",
							seriesId: "closed",
							serviceDate: closedOn,
							note: null,
							publicNote: "設備点検のため",
						},
						...calendar.entries,
					],
				};
				return route.fulfill({ json: { success: true, data } });
			});
			await page.goto(`${SHOP}/page/calendar`);
			const day = page.getByRole("button", { name: /^12月25日/ });
			await day.first().waitFor();
			const sheet = page.getByRole("dialog");
			return async (scene) => {
				await scene.start();
				scene.say("カレンダーで、休業する日付を選択します");
				scene.hold(1.4);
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
				await scene.tap(button(page, "28組の予約を残して保存する"), { wait: page.getByText(/^保存しました。/) });
				scene.say("保存した後は、一覧から予約を開いて、変更とキャンセルができます");
				scene.hold(2.2);
				await scene.zoom();
				await scene.tap(button(page.getByRole("dialog"), "閉じる").last(), { wait: day });
				scene.say("休業日は、店舗ページとネット予約の受付に反映されます");
				scene.hold(2.2);
				await scene.still("登録した休業日は、カレンダーに表示する。", day.first());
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
				scene.hold(2.4);
				await scene.still("リスト：時刻の順に、お名前・人数・卓・ステータスを確認できる。");
				await scene.scroll(420);
				scene.say("タイムライン：卓と時間帯ごとに、空席を確認できます");
				await scene.tap(tab(page, "タイムライン"), { wait: page.locator("[data-card]") });
				scene.hold(2.4);
				await scene.still("タイムライン：卓ごとの空き時間と、来店中・来店前の予約を一画面で確認できる。");
				const map = page.getByRole("region", { name: /の配置図$/ });
				scene.say("フロア：店内の配置図に、現在の着席状況を表示します");
				await scene.tap(tab(page, "フロア"), { wait: map });
				scene.hold(2.4);
				await scene.still("フロア：配置図の上で、来店中の卓・次の予約・空席を確認できる。", map);
				scene.say("卓を選択すると、予約の内容と次の操作を表示します");
				const table = map.getByRole("button", { name: /^T6/ });
				await scene.tap(table);
				scene.hold(2.4);
				await page.keyboard.press("Escape");
				scene.say("カレンダー：日ごとの組数と人数を確認できます");
				await scene.tap(tab(page, "カレンダー"), { wait: page.getByRole("button", { name: /12月24日/ }) });
				scene.hold(3);
				await scene.still("カレンダー：1 か月の予約の状況を確認し、日付を選択して台帳を開く。");
			};
		},
	},
	{
		id: "flow-reservation-new",
		title: "予約の登録",
		text: "電話を受けながら、1 つの画面で予約を登録する。満席の時刻を区別して表示し、空いている卓へ自動で配席する。",
		chapter: "store",
		device: "pc",
		poster: 2,
		publicAs: "予約の登録・変更・取消",
		open: async ({ page }) => {
			await openAt(page, "/ledger", page.locator("[data-card]"));
			const form = page.getByRole("dialog", { name: "予約の登録" });
			const result = form.getByTestId("seat-result");
			// 説明の文と画面の内容が一致しない場合に失敗とするため、配席の結果を待つ
			const placed = form.locator("[data-testid=seat-result][data-placed=true]");
			return async (scene) => {
				await scene.start();
				scene.say("台帳の画面で「予約を登録する」を選択します");
				await scene.tap(page.getByRole("button", { name: "予約を登録する" }), { wait: placed });
				scene.say("人数を選択すると、空席のある時刻だけを選択できます");
				const time = form.getByRole("button", { name: /^21:15/ });
				await scene.tap(form.getByRole("button", { name: "4名", exact: true }), { wait: time });
				await scene.zoom(form.getByRole("button", { name: "4名", exact: true }), time);
				scene.hold(1.6);
				await scene.still("満席の時刻を区別し、登録できる時刻だけを選択できる。", time);
				scene.say("時刻を選択すると、空いている卓へ自動で配席します");
				await scene.tap(time, { wait: placed });
				await scene.zoom(result);
				scene.hold(1.8);
				await scene.still("配席先の卓と利用できる時間を、登録の前に確認できる。", result);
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
	SETUP_FLOWS.reseat,
	{
		id: "flow-seating",
		title: "配席",
		text: "自動の配席の案と変更点を確認し、営業日の卓を確定する。",
		chapter: "store",
		device: "pc",
		poster: 1,
		publicAs: "席の自動割り当て",
		open: async ({ page }) => {
			await openAt(page, "/seating", button(page, "この配席で確定する"), { ledger: "many" });
			const apply = button(page, /^この案で \d+件を配席する$/);
			return async (scene) => {
				await scene.start();
				scene.say("未配席の予約に、配席の案を表示します");
				const plan = page.getByRole("list", { name: "未配席の予約" });
				await scene.zoom(plan, apply);
				scene.hold(1.8);
				await scene.still("空席への配席の案を、確定する前に確認できる。", plan);
				scene.say("内容を確認して、案のとおりに配席します");
				await scene.tap(apply, { wait: page.getByTestId("toast") });
				scene.hold(1.2);
				await scene.zoom();
				scene.say("「この配席で確定する」を選択すると、配席を確定します");
				await scene.tap(button(page, "この配席で確定する"), { wait: button(page, "配席の確定を解除する") });
				scene.hold(1.8);
				await scene.still("確定した後に変更された予約だけを、変更点として表示する。");
			};
		},
	},
	SETUP_FLOWS.tableChange,
	{
		id: "flow-visit",
		title: "来店から退店まで",
		text: "お客様の来店から退店までの記録を、予約台帳の 1 つの画面で行う。",
		chapter: "store",
		device: "pc",
		poster: 2,
		publicAs: "予約の登録・変更・取消",
		open: async ({ page }) => {
			const store = await openAt(page, "/ledger", page.locator("[data-card]"));
			const ledger = new Ledger(page, store.root);
			const name = "Emily Carter";
			const card = ledger.card(name);
			const action = (label: string) => button(ledger.panel, label);
			const statusOf = (status: string) => page.locator(`[data-card][data-status=${status}]`, { hasText: name });
			return async (scene) => {
				await scene.start();
				scene.say("お客様の来店時に、台帳で予約を選択します");
				await scene.tap(card, { wait: action("着席する") });
				await scene.zoom(ledger.panel);
				scene.hold(1.8);
				await scene.still("予約を選択すると、アレルギーを含む内容と、次の操作を表示する。", ledger.panel);
				scene.say("「着席する」を選択すると、着席中になります");
				await scene.tap(action("着席する"), { wait: statusOf("seated") });
				scene.hold(1.4);
				await scene.still("着席中のお客様の、滞在時間と退店の予定を確認できる。", ledger.panel);
				await scene.zoom();
				scene.say("台帳では、着席中の予約を色で区別して表示します");
				await scene.zoom(card);
				scene.hold(1.8);
				await scene.zoom();
				scene.say("お会計の後は、着席中の予約を選択して「退店する」を選択します");
				const leaving = "木村 恵子";
				await scene.tap(ledger.card(leaving), { wait: ledger.panel.getByText(`${leaving} 様`) });
				scene.hold(1);
				await scene.tap(action("退店する"), {
					wait: page.locator("[data-card][data-status=left]", { hasText: leaving }),
				});
				scene.say("退店を記録すると、卓が空席に戻ります");
				await scene.zoom(ledger.card(leaving), ledger.lane("T1").locator("[data-lane-label]"));
				scene.hold(2);
				await scene.still("退店の記録は、台帳の色とステータスに反映される。", ledger.card(leaving));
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
			const name = "Emily Carter";
			const strip = page.getByTestId("strip-offline");
			const form = page.getByRole("dialog", { name: "予約の登録" });
			return async (scene) => {
				await scene.start();
				store.isCut = true;
				await page.context().setOffline(true);
				scene.say("通信が切れている間に、来店を記録します");
				await scene.tap(ledger.card(name), { wait: button(ledger.panel, "着席する") });
				await scene.tap(button(ledger.panel, "着席する"), { wait: strip });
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
				await scene.tap(button(form, "折り返し連絡として登録する").last(), { wait: ledger.card("二階堂 早苗") });
				scene.say("接続が戻るまでは、仮予約として台帳に表示します");
				await scene.zoom(ledger.card("二階堂 早苗"));
				scene.hold(2.4);
				await scene.zoom();
				scene.say("接続が戻ると、未送信の操作を自動で送信します");
				store.isCut = false;
				await page.context().setOffline(false);
				await scene.see(ledger.toast(/送信しました/));
				scene.hold(1.4);
				await scene.still("接続が戻ると、未送信の操作をまとめて送信する。", ledger.toast(/送信しました/));
				scene.say("システムが空席を確認し、仮予約を予約として確定します");
				await scene.zoom(ledger.card(name), ledger.card("二階堂 早苗"));
				scene.hold(3);
			};
		},
	},
	{
		id: "flow-web-stop",
		title: "ネット予約の受付の停止",
		text: "混雑する時間帯だけ、ネット予約の受付を停止する。電話と店頭の予約は、停止中も登録できる。",
		chapter: "store",
		device: "pc",
		poster: 2,
		publicAs: "店舗の予約ページ",
		open: async ({ page }) => {
			const slots = page.getByTestId("slots");
			await openAt(page, "/availability", slots.getByText("受付中"));
			const form = page.getByRole("dialog", { name: "ネット予約の受付停止" });
			return async (scene) => {
				await scene.start();
				scene.say("時間帯ごとの空席と、ネット予約の受付の状態を確認します");
				await scene.reveal(slots, 0.2);
				scene.hold(1.6);
				scene.say("停止する時間帯を指定します");
				await scene.tap(button(page, "時間帯を指定して停止する"), { wait: form });
				await scene.zoom(form.getByLabel("対象の席種"), form.getByLabel("終了時刻"));
				await scene.select(form.getByLabel("開始時刻"), "21:00");
				await scene.select(form.getByLabel("終了時刻"), "22:00");
				scene.hold(1.2);
				await scene.still("時間帯と席種を指定して、ネット予約の受付を停止する。", form);
				await scene.tap(button(form, "受付を停止する"), { wait: page.getByTestId("web-stop") });
				await scene.zoom();
				scene.say("指定した時間帯は、空席の表でも停止中になります");
				await scene.reveal(slots, 0.2);
				scene.hold(1.8);
				await scene.still("停止した時間帯は、空席の表に「受付停止中」と表示する。", slots);
				scene.say("「停止を解除する」を選択すると、受付を再開します");
				await scene.tap(button(page.getByTestId("web-stop"), /解除する$/), {
					wait: page.getByText("停止する時間帯は設定されていません"),
				});
				scene.hold(1.4);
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
			// 予約台帳の場面と、本日の予約・要対応の件数を一致させる
			const inbox = { data: { items: [], nextCursor: null, openCounts: {} } };
			await openGuests(page, {
				kind: "many",
				ledger: sampleLedger(),
				answer: ({ path }) => (path === "/inbox" ? inbox : undefined),
			});
			await page.goto(`${SHOP}/guests`);
			const row = page.getByRole("button", { name: /^清水 由美 様/ });
			await row.filter({ visible: true }).first().waitFor();
			return async (scene) => {
				await scene.start();
				scene.say("お名前・フリガナ・電話番号の下 4 桁で検索します");
				await scene.type(
					page.getByRole("main").getByRole("searchbox").or(page.getByRole("main").getByRole("textbox")).first(),
					"清水",
				);
				await scene.see(row.filter({ visible: true }));
				scene.hold(1.4);
				scene.say("顧客を選択すると、来店の履歴と注意事項を表示します");
				await scene.tap(row.filter({ visible: true }), { wait: page.getByText("同じ方の可能性がある顧客") });
				scene.hold(2.6);
				await scene.still("アレルギーと接客メモを、画面の上部で確認できる。");
				scene.say("来店ごとの卓・コース・会計額も確認できます");
				await scene.reveal(page.getByRole("heading", { name: "来店履歴と予約" }), 0.12);
				scene.hold(2.6);
				await scene.still("来店の履歴：日時・人数・卓・ステータスを、来店ごとに確認できる。");
			};
		},
	},
	{
		id: "flow-analytics",
		title: "分析（来店と予約）",
		text: "週間レポートで前週からの増減を確認し、予約の分析で指標・期間を切り替えて、曜日と時間帯ごとの内訳を確認する。",
		chapter: "store",
		device: "pc",
		poster: 1,
		publicAs: "予約と来店の分析",
		open: async ({ page }) => {
			const store = await openStore(page, { ledger: sampleLedger() });
			const metric = (name: string) =>
				page.getByRole("group", { name: "表示する指標" }).getByRole("button", { name: new RegExp(`^${name}`) });
			await page.goto(`${store.root}/analytics`);
			await metric("売上").waitFor();
			return async (scene) => {
				await scene.start();
				scene.say("週間レポート：先週の実績と、前週からの増減を確認します");
				scene.hold(1.8);
				await scene.still("週間レポート：来店人数・売上・客単価の増減と、今後 7 日間の予約を表示する。");
				scene.say("指標を選択すると、グラフが切り替わります");
				await scene.tap(metric("売上"));
				scene.hold(1.4);
				scene.say("予約の分析：来店・予約・キャンセルの推移を確認します");
				await scene.tap(tab(page, "予約の分析"), { wait: metric("予約数") });
				scene.hold(1);
				await scene.tap(metric("予約数"));
				scene.hold(1.4);
				await scene.still("予約の分析：指標を選択して、前の期間と比較する。");
				scene.say("期間を、直近 13 週間に変更します");
				await scene.tap(button(page, /直近4週間/), { wait: button(page, /直近13週間/) });
				await scene.tap(button(page, /直近13週間/));
				scene.hold(1.4);
				const grid = page.getByRole("heading", { name: "曜日と時間帯" });
				scene.say("曜日と時間帯ごとに、混雑とお断りの状況を確認します");
				await scene.reveal(grid, 0.12);
				scene.hold(1);
				await scene.tap(page.getByRole("radio", { name: "お断り", exact: true }).or(button(page, "お断り")));
				scene.hold(1.8);
				await scene.still("曜日と時間帯：色の濃さで、混雑する時間帯とお断りの多い時間帯を確認できる。");
			};
		},
	},
	{
		id: "flow-analytics-posts",
		title: "分析（料理の投稿別の実績）",
		text: "料理の投稿の表示回数から、店舗ページの閲覧・予約・来店までの実績を確認し、投稿ごとに比較する。",
		chapter: "store",
		device: "pc",
		poster: 2,
		publicAs: "予約と来店の分析",
		open: async ({ page }) => {
			const store = await openStore(page, { ledger: sampleLedger() });
			const metric = (name: string) =>
				page.getByRole("group", { name: "表示する指標" }).getByRole("button", { name: new RegExp(`^${name}`) });
			await page.goto(`${store.root}/analytics/discovery`);
			await metric("店舗ページの閲覧").waitFor();
			return async (scene) => {
				await scene.start();
				scene.say("掲載実績：料理の投稿の表示回数を確認します");
				scene.hold(1.6);
				await scene.still("掲載実績：表示・閲覧・問い合わせ・予約の推移と、投稿した日を表示する。");
				scene.say("指標を選択すると、予約につながった件数を確認できます");
				await scene.tap(metric("予約"));
				scene.hold(1.6);
				const funnel = page.getByText("表示から来店まで").first();
				scene.say("表示から来店までの、段階ごとの割合を確認します");
				await scene.zoom(funnel, page.getByText("なに食べよからの予約").first());
				scene.hold(1.8);
				await scene.still("投稿の表示から、店舗ページの閲覧・予約・来店までの割合を確認できる。");
				await scene.zoom();
				scene.say("投稿ごとに、表示回数・保存・予約・来店を比較します");
				await scene.reveal(page.getByRole("heading", { name: "料理の投稿" }), 0.1);
				scene.hold(1.8);
				await scene.still("料理の投稿：予約と来店につながった料理を、写真とともに確認できる。");
				scene.say("項目名を選択すると、多い順に並べ替えます");
				await scene.tap(button(page, "予約の多い順に並べ替える"));
				scene.hold(1.8);
			};
		},
	},
	{
		id: "flow-coupon",
		title: "クーポンの作成",
		text: "特典の内容・利用条件・期間を入力して、クーポンを公開する。",
		chapter: "store",
		device: "pc",
		poster: 2,
		publicAs: "クーポン",
		open: async ({ page }) => {
			const create = button(page, "クーポンを登録する");
			await openAt(page, "/coupons", create);
			let list = sampleCoupons();
			await answer(page, "/coupons", (route) => {
				if (route.request().method() === "GET") return list;
				const created = {
					...list.coupons[0]!,
					...route.request().postDataJSON(),
					state: "active",
					usedCount: 0,
					reservedCount: 0,
				};
				list = { ...list, coupons: [created, ...list.coupons] };
				return null;
			});
			await page.reload();
			await page.getByText(list.coupons[0]!.title).first().waitFor();
			const sheet = page.getByRole("dialog", { name: "クーポンの登録" });
			const title = "ビール1杯無料";
			return async (scene) => {
				await scene.start();
				scene.say("「クーポンを登録する」を選択します");
				await scene.tap(create, { wait: sheet });
				const price = sheet.getByLabel(/^提供する品の通常価格/);
				await scene.zoom(sheet.getByLabel(/^クーポン名/), price);
				scene.say("クーポン名と、特典の種類を入力します");
				await scene.type(sheet.getByLabel(/^クーポン名/), title);
				await scene.tap(sheet.getByText("料理・飲み物を無料で提供"));
				await scene.type(price, "600");
				await scene.still("無料の提供・定額の割引・一定の割合の割引から選択する。", sheet);
				scene.say("景品表示法の上限を超える場合は、必要な条件を表示します");
				const raise = button(sheet, /^最低会計額を .+に変更する$/);
				await scene.reveal(raise, 0.5);
				await scene.zoom(raise);
				scene.hold(2);
				await scene.still("無料で提供できる上限を確認し、最低会計額を設定する。", sheet);
				await scene.tap(raise);
				scene.say("お客様への表示を確認して、公開します");
				await scene.zoom();
				await scene.reveal(sheet.getByText("お客様への表示"), 0.5);
				await scene.zoom(sheet.getByText("お客様への表示"), button(sheet, "登録して公開する"));
				scene.hold(2);
				await scene.still("お客様への表示を、公開の前に確認できる。", sheet);
				await scene.zoom();
				await scene.tap(button(sheet, "登録して公開する"), { wait: page.getByTestId("toast") });
				scene.say("公開したクーポンは、一覧で状態と利用数を確認できます");
				scene.hold(2);
				await scene.still("一覧で、公開中・開始前・停止中・終了の状態を確認できる。");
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
			await showSampleHost(page);
			await openGuestPages(page, { booked });
			await page.goto(`/r/${KEY}?date=${DAY}&party=2`);
			await button(page, /^19:00/)
				.first()
				.waitFor();
			return async (scene) => {
				await scene.start();
				scene.say("人数・日付・時刻を選択します");
				scene.hold(3);
				await scene.still("空席のある時刻だけを選択できる。");
				await scene.tap(button(page, /^19:00/), { wait: page.getByText(/お席を確保しています/) });
				scene.say("入力が終わるまで、お席を確保します");
				scene.hold(2.6);
				await scene.still("コースと席の種類を選択する。入力の間は、席を確保する。");
				await scene.tap(button(page, "次へ"), { wait: page.getByLabel(/^お名前/) });
				scene.say("お名前とメールアドレスを入力します");
				await scene.type(page.getByLabel(/^お名前/), booked.guestName);
				// ログインしないお客様は、予約の確定をメールで受け取る（メールアドレスは必須、電話番号は任意）
				await scene.type(page.getByLabel(/^メールアドレス/), "guest@example.com");
				scene.say("店舗からの質問に回答します");
				await scene.tap(page.getByText("いいえ", { exact: true }));
				await scene.tap(button(page, "えび"));
				await scene.still("アレルギーなどの回答は、予約台帳に表示される。");
				scene.say("予約を確定します");
				await scene.tap(button(page, "この内容で予約する"), { wait: page.getByText("予約が確定しました") });
				scene.hold(2.6);
				await scene.still("確認ページから、変更とキャンセルの手続きができる。");
			};
		},
	},
	SETUP_FLOWS.guestMessages,
];
