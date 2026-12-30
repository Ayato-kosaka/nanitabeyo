import type { Locator, Page } from "@playwright/test";
import { maskRecipient } from "@shared/domain/messaging";
import type { SeatCounts } from "@shared/domain/storeSetup";
import { Ledger } from "../support/ledger";
import { record } from "../support/messages";
import { namesOf } from "../support/moves";
import { openStore } from "../support/store";
import { openSetup } from "../support/storeSetup";
import { TODAY } from "../support/test";
import type { Flow } from "./flows";
import { SHOP } from "./open";
import { DISHES, floorFrom, openNewOwner, openSampleDishes, photoFile, sampleLedger, sampleMovable } from "./sample";

/** アカウントの作成・店舗の登録・料理の登録・席の入れ替え・お客様への通知の場面。場面の順は flows.ts で決める */
const button = (at: Page | Locator, name: string | RegExp) =>
	at.getByRole("button", { name, exact: typeof name === "string" });

const signUp: Flow = {
	id: "flow-sign-up",
	title: "新規アカウントの作成",
	text: "メールアドレスとパスワードを登録し、届いた確認コードを入力して、店舗の登録へ進む。",
	chapter: "store",
	device: "pc",
	poster: 1,
	open: async ({ page, allow }) => {
		await openNewOwner(page, { isSignedIn: false });
		// 認証のサービスへの通信は、見本の応答を返す。外部へは送信しない
		allow(/^よそへの通信: https:\/\/pr-check\.supabase\.co$/);
		const email = "owner@example.com";
		const now = "2026-12-24T09:00:00Z";
		const user = {
			id: "0b6f7c3e-2f0a-4c58-8f0e-8b2e5a1c9d20",
			aud: "authenticated",
			role: "authenticated",
			email,
			app_metadata: { provider: "email", providers: ["email"] },
			user_metadata: {},
			identities: [],
			created_at: now,
			updated_at: now,
		};
		const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
		const expiresAt = Date.parse(now) / 1000 + 30 * 24 * 3600;
		const token = `${part({ alg: "HS256" })}.${part({ sub: user.id, email, exp: expiresAt })}.x`;
		await page.route("https://pr-check.supabase.co/auth/v1/**", (route) => {
			const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
			const { pathname } = new URL(route.request().url());
			if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
			if (pathname.endsWith("/signup")) return route.fulfill({ json: user, headers });
			const session = {
				access_token: token,
				refresh_token: "fake",
				token_type: "bearer",
				expires_in: 30 * 24 * 3600,
				expires_at: expiresAt,
				user,
			};
			return route.fulfill({ json: pathname.endsWith("/user") ? user : session, headers });
		});
		await page.goto("/login?mode=signup");
		await page.getByRole("heading", { name: "店舗の登録" }).waitFor();
		const form = page.locator("main form");
		return async (scene) => {
			await scene.start();
			scene.say("メールアドレスとパスワードを入力します");
			await scene.zoom(form);
			await scene.type(page.getByLabel("メールアドレス"), email);
			await scene.type(page.locator("input[type=password]"), "mihon-no-tenpo-2026");
			await scene.still("Google のアカウント、またはメールアドレスで登録できる。", form);
			scene.say("「アカウントを作成する」を選択すると、確認コードが届きます");
			const code = page.getByLabel("6桁のコード");
			await scene.tap(button(page, "アカウントを作成する"), { wait: code });
			scene.hold(1.2);
			scene.say("メールに届いた6桁のコードを入力します");
			await scene.type(code, "204816");
			await scene.still("メールアドレスを、確認コードで確認する。");
			await scene.zoom();
			scene.say("アカウントの作成後は、続けて店舗を登録します");
			await scene.tap(button(page, "確認する"), { wait: page.getByRole("heading", { name: "店舗を登録する" }) });
			scene.hold(2);
			await scene.still("アカウントの作成後に、店舗の登録の画面を表示する。");
		};
	},
};

/** 店舗の登録で入力する席数。次の場面の配置図も、この席数から作成する */
const SEATS: SeatCounts = { counterSeats: 8, tablesOfTwo: 4, tablesOfFour: 6, privateRooms: 1, privateRoomSeats: 8 };
const storeSetup: Flow = {
	id: "flow-store-setup",
	title: "店舗の登録（店舗名・営業時間・席数）",
	text: "店舗名を検索して登録し、営業時間と席数を入力する。卓と配置図は、席数から自動で作成される。",
	chapter: "store",
	device: "pc",
	poster: 2,
	open: async ({ page }) => {
		await openNewOwner(page, { isSignedIn: true });
		await page.goto("/app/start");
		await page.getByRole("heading", { name: "店舗を登録する" }).waitFor();
		const found = page.getByRole("list", { name: "見つかった店舗" }).getByRole("button");
		const steps = page.getByRole("navigation", { name: "設定の一覧" });
		const pattern = page.getByText("ランチとディナー", { exact: true });
		const seats = (name: string) => page.getByRole("group", { name }).getByRole("textbox", { name });
		return async (scene) => {
			await scene.start();
			scene.say("店舗名または電話番号で、登録する店舗を検索します");
			await scene.type(page.getByRole("textbox", { name: "店舗名または電話番号" }), "炭火焼鳥 灯り");
			await scene.see(found);
			scene.hold(0.6);
			await scene.still("公開情報から店舗を検索し、選択して登録する。");
			await scene.tap(found, { wait: button(page, "この店舗を登録する") });
			scene.say("契約する会社名と、担当者のお名前を入力します");
			const company = page.getByLabel(/^契約する会社名または屋号/);
			await scene.zoom(company, page.getByLabel(/^お名前/));
			// 店舗名が入力されているため、削除してから入力する
			await company.fill("");
			await scene.type(company, "灯り商店");
			const owner = page.getByLabel(/^お名前/);
			await owner.fill("");
			await scene.type(owner, "宇佐美 千歳");
			scene.hold(0.6);
			await scene.zoom();
			await scene.tap(button(page, "この店舗を登録する"), { wait: steps });
			scene.say("店舗の登録後に、公開までの設定を順に行います");
			scene.hold(2);
			scene.say("営業時間は、営業形態と定休日を選択して登録します");
			await scene.tap(steps.getByRole("button", { name: /^営業時間/ }), { wait: pattern });
			await scene.tap(pattern, { wait: page.getByText("定休日").first() });
			await scene.tap(page.getByText("水", { exact: true }));
			scene.hold(1.2);
			await scene.still("営業形態と定休日を選択すると、1 週間の営業時間が入力される。");
			await scene.tap(button(page, "この営業時間を保存する"), { wait: seats("4名の卓") });
			scene.say("席数を入力すると、卓と配置図を自動で作成します");
			await scene.type(seats("カウンター"), String(SEATS.counterSeats));
			await scene.type(seats("2名の卓"), String(SEATS.tablesOfTwo));
			await scene.type(seats("4名の卓"), String(SEATS.tablesOfFour));
			const roomSeats = seats("個室1室あたりの人数");
			await scene.type(seats("個室"), String(SEATS.privateRooms));
			await scene.see(roomSeats);
			await roomSeats.fill("");
			await scene.type(roomSeats, String(SEATS.privateRoomSeats));
			await scene.reveal(page.getByText("作成される配置"), 0.12);
			scene.hold(1.6);
			await scene.still("席数から、卓名・配置・連結できる組み合わせを作成する。");
			await scene.tap(button(page, "この席数で作成する"), {
				wait: page.getByRole("heading", { level: 1, name: "ネット予約の受付設定" }),
				after: 0,
			});
			scene.say("続けて、ネット予約の受付条件を設定します");
			scene.hold(2.4);
		};
	},
};

const floorSetup: Flow = {
	id: "flow-floor-setup",
	title: "店舗の登録（席とフロア）",
	text: "配置図の上で、卓の位置・卓名・人数を変更する。変更は、予約台帳の配席とネット予約の空席に反映される。",
	chapter: "store",
	device: "pc",
	poster: 1,
	open: async ({ page }) => {
		await openSetup(page, { kind: "full", answers: { "GET /floor": floorFrom(SEATS) } });
		await page.goto(`${SHOP}/settings/floor`);
		const table = (name: string) =>
			page.locator("[data-table]", { hasText: name }).or(button(page, new RegExp(`^${name} `)));
		await table("T10").first().waitFor();
		return async (scene) => {
			await scene.start();
			scene.say("登録した席数から作成された配置図を、店内に合わせて変更します");
			scene.hold(1.4);
			const box = (await table("T10").first().boundingBox())!;
			scene.say("卓はドラッグで移動できます");
			await scene.drag(table("T10").first(), [box.x + box.width / 2 + 40, box.y + box.height / 2 + 90]);
			scene.hold(1);
			await scene.still("卓をドラッグして、実際の配置に合わせる。", table("T10").first());
			scene.say("卓を選択すると、卓名・席種・人数を変更できます");
			const name = page.getByLabel("卓名", { exact: true });
			await scene.tap(table("T10"), { wait: name });
			await name.fill("");
			await scene.type(name, "窓側");
			scene.hold(1.2);
			await scene.still("卓名・席種・最多人数・配席の優先度を、卓ごとに設定する。");
			await scene.tap(button(page, "保存する"), { wait: page.getByTestId("toast") });
			scene.say("保存した内容は、予約台帳とネット予約の空席に反映されます");
			scene.hold(2);
			await scene.still("保存した配置は、予約台帳のフロアに表示される。");
		};
	},
};

const dishNew: Flow = {
	id: "flow-dish-new",
	title: "料理の登録",
	text: "縦長の写真を複数枚選択し、料理名・料理の種類・価格を入力して登録する。お客様への表示を同じ画面で確認できる。",
	chapter: "store",
	device: "pc",
	poster: 3,
	publicAs: "店舗ページ",
	open: async ({ page }) => {
		await openStore(page, { ledger: sampleLedger() });
		const photos = ["karaage", "karaage-2", "karaage-3"];
		await openSampleDishes(page, photos);
		await page.goto(`${SHOP}/menus`);
		await button(page, `${DISHES[0]!.name}を編集する`).first().waitFor();
		const name = page.getByRole("textbox", { name: /^料理名(?!・)/ });
		return async (scene) => {
			await scene.start();
			scene.say("登録した料理を、写真付きの一覧で管理します");
			scene.hold(1.4);
			await scene.still("料理の一覧。写真・価格・公開の状態・売り切れを確認できる。");
			scene.say("「料理を登録する」を選択します");
			await scene.tap(button(page, "料理を登録する").filter({ visible: true }), { wait: name });
			scene.say("縦長の写真を選択します。複数枚をまとめて登録できます");
			page.once("filechooser", (chooser) => void chooser.setFiles(photos.map(photoFile)));
			await scene.tap(page.getByText("端末から選択する").first(), {
				wait: page.getByRole("button", { name: "3点目の操作" }),
			});
			scene.hold(1.6);
			await scene.still("先頭の写真が一覧の表紙になる。並び順と表示範囲は変更できる。");
			scene.say("料理名を入力すると、料理の種類の候補を表示します");
			await scene.type(name, "鶏の唐揚げ");
			const decide = button(page, "「唐揚げ」に決定する");
			await scene.see(decide);
			await scene.tap(decide);
			await scene.type(page.getByLabel("価格", { exact: true }), "680");
			scene.say("お客様への表示を、登録の前に確認できます");
			await scene.zoom(page.getByLabel("お客様への表示").first());
			scene.hold(2);
			await scene.still(
				"入力した内容は、お客様への表示にすぐに反映される。",
				page.getByLabel("お客様への表示").first(),
			);
			await scene.zoom();
			const added = button(page, "鶏の唐揚げを編集する");
			await scene.tap(button(page, "登録する"), { wait: added });
			scene.say("登録した料理は、一覧とお客様の画面に表示されます");
			await scene.reveal(added.first(), 0.5);
			scene.hold(2);
			await scene.still("登録した料理は、一覧に追加される。", added.first());
		};
	},
};

const reseat: Flow = {
	id: "flow-auto-reseat",
	title: "自動配席（予約の席を入れ替えて 1 組を受け付ける）",
	text: "空席が無い時刻でも、来店前の予約の席を入れ替えて受け付ける案を表示する。移す予約と前後の卓を確認してから登録する。",
	chapter: "store",
	device: "pc",
	poster: 2,
	publicAs: "席の自動割り当て",
	open: async ({ page }) => {
		// 来店前の 2 組を移すと、隣り合う 2 卓が空き、6 名の予約が入る状態
		const found = sampleMovable();
		const store = await openStore(page, { ledger: found.state });
		const ledger = new Ledger(page, store.root);
		await ledger.open();
		const [first, second] = found.proposal.moves.map(
			({ reservationId }) => found.state.reservations[reservationId]!.guestName!,
		) as [string, string];
		const [fromA, fromB] = found.proposal.moves.map(({ from }) => namesOf(found.state, from)) as [string, string];
		const [toA, toB] = found.proposal.moves.map(({ to }) => namesOf(found.state, to)) as [string, string];
		const clock = `${Math.floor(found.minute / 60)}:${String(found.minute % 60).padStart(2, "0")}`;
		const table = namesOf(found.state, found.proposal.tableIds);
		const form = page.getByRole("dialog", { name: "予約の登録" });
		const review = page.getByRole("dialog", { name: "席の移動の確認" });
		const result = form.getByTestId("seat-result");
		const guest = "久遠寺 透子";
		return async (scene) => {
			await scene.start();
			scene.say(`${clock}は、${fromB}と${fromA}に予約があり、6名が入る空席がありません`);
			scene.hold(1.6);
			await scene.zoom(ledger.card(first), ledger.card(second));
			scene.hold(3);
			await scene.still(`入れ替えの前。${fromB}・${fromA}に、来店前の予約が入っている。`, ledger.card(first));
			await scene.zoom();
			scene.say("6名の予約を登録します");
			await scene.tap(button(page, "予約を登録する"), { wait: button(form, "6名") });
			const time = form.getByRole("button", { name: `${clock} 席の移動が必要`, exact: true });
			await scene.tap(button(form, "6名"), { wait: time });
			scene.say("ほかの予約の席を移すと入る時刻を、区別して表示します");
			await scene.tap(time, { wait: result });
			await scene.zoom(time, result);
			scene.hold(2.2);
			await scene.still("席を移せば入る時刻と、移す予約の内訳を表示する。", result);
			await scene.zoom();
			scene.say("お名前を入力し、「席の移動を確認する」を選択します");
			await scene.type(form.getByLabel("お名前"), guest);
			await scene.tap(button(form, "席の移動を確認する"), { wait: review });
			scene.say("移す予約と、移動の前後の卓を確認して、登録します");
			await scene.zoom(review);
			scene.hold(3);
			await scene.still("移す予約と、移動の前後の卓を、登録の前に確認する。", review);
			await scene.zoom();
			await scene.tap(button(review, "席を移して登録する"), { wait: ledger.card(guest) });
			scene.say(`2組を${toB}と${toA}へ移し、空いた${table}に6名の予約を登録しました`);
			scene.hold(2);
			await scene.zoom(ledger.card(first), ledger.card(second), ledger.card(guest));
			scene.hold(5);
			await scene.still("入れ替えの後。2 組を別の卓へ移し、空いた 2 卓を連結して 6 名を配席した。", ledger.card(guest));
		};
	},
};

const tableChange: Flow = {
	id: "flow-table-change",
	title: "席の変更",
	text: "予約の詳細から卓を選択するか、台帳の上でドラッグして、卓を変更する。直後は 1 回の操作で元に戻せる。",
	chapter: "store",
	device: "pc",
	poster: 1,
	publicAs: "予約の登録・変更・取消",
	open: async ({ page }) => {
		const store = await openStore(page, { ledger: sampleLedger() });
		const ledger = new Ledger(page, store.root);
		await ledger.open();
		// 21:00 の予約を、同じ時刻に空席になる卓へ移す
		const name = "渡辺 拓也";
		const [to, near] = ["T4", "T3"];
		const card = ledger.card(name);
		await card.scrollIntoViewIfNeeded();
		const picker = page.getByRole("dialog", { name: /卓の選択/ });
		return async (scene) => {
			await scene.start();
			scene.say("予約を選択し、「卓を変更する」を選択します");
			await scene.tap(card, { wait: button(ledger.panel, "卓を変更する") });
			await scene.tap(button(ledger.panel, "卓を変更する"), { wait: picker });
			await scene.zoom(picker);
			scene.say("卓ごとに、空席の状況と人数の条件を確認できます");
			scene.hold(2);
			await scene.still("移動できる卓と、移動できない理由を表示する。", picker);
			await scene.tap(picker.getByRole("button", { name: new RegExp(`^${to}\\s`) }), {
				wait: page.getByTestId("toast"),
			});
			await scene.zoom();
			scene.say(`${to}へ変更しました。「元に戻す」も選択できます`);
			scene.hold(1.6);
			await scene.still("変更した直後は、「元に戻す」で取り消せる。", page.getByTestId("toast"));
			scene.say("台帳の上で予約をドラッグしても、卓を変更できます");
			// 詳細を閉じると、予約の時間帯がすべて表示される
			await scene.tap(button(ledger.panel, "閉じる"));
			const lane = (await ledger.lane(near).boundingBox())!;
			const box = (await card.boundingBox())!;
			await scene.drag(card, [box.x + 40, lane.y + 26]);
			await scene.zoom(card, ledger.lane(near).locator("[data-lane-label]"));
			scene.hold(1.8);
			await scene.still("ドラッグした先の卓へ、予約が移動する。", card);
		};
	},
};

const guestMessages: Flow = {
	id: "flow-guest-messages",
	title: "予約の通知の送信の記録",
	text: "予約の確定と来店前の確認の通知について、送信の結果を予約ごとに確認し、未達の場合は宛先を修正して再送信する。",
	chapter: "store",
	device: "pc",
	poster: 1,
	open: async ({ page }) => {
		const store = await openStore(page, { ledger: sampleLedger() });
		const row = Object.values(store.state.reservations)
			.filter((one) => one.status === "confirmed" && one.guestName && one.guestPhoneE164 && one.source === "phone")
			.filter((one) => one.startMs > store.nowMs() + 10 * 60_000)
			.sort((a, b) => a.startMs - b.startMs)[0]!;
		const sms = { channel: "sms", recipient: maskRecipient("sms", row.guestPhoneE164!) } as const;
		store.messages.records = [
			record(3, row, { ...sms, kind: "reminder", status: "failed", error: "unreachable" }),
			record(30, row, { ...sms, kind: "confirmed", status: "delivered" }),
		];
		await page.goto(`${store.root}/ledger/list?date=${TODAY}`);
		const item = page.locator(`[data-row="${row.id}"]`);
		await item.waitFor();
		const section = page
			.locator("section")
			.filter({ has: page.getByRole("heading", { name: "お客様への通知" }) })
			.last();
		const resend = button(section, "宛先を修正して再送信する");
		const dialog = page.getByRole("dialog", { name: "宛先を修正して再送信する" });
		return async (scene) => {
			await scene.start();
			scene.say("予約の一覧で、来店前の確認への回答を確認します");
			await scene.reveal(item, 0.4);
			scene.hold(1.4);
			await scene.zoom(item.getByText("回答なし").first());
			scene.hold(2.4);
			await scene.zoom();
			scene.say("予約の詳細に、通知の種類・日時・結果を表示します");
			await page.goto(`${store.root}/reservations/${row.id}?date=${TODAY}`);
			await scene.see(resend);
			await scene.reveal(section, 0.15);
			await scene.zoom(section);
			scene.hold(2.2);
			await scene.still("到達と未達を、通知ごとに確認できる。", section);
			scene.say("未達の場合は、宛先を修正して再送信します");
			await scene.tap(resend, { wait: dialog });
			const phone = dialog.getByLabel("携帯電話番号");
			await scene.zoom(dialog);
			// 登録済みの番号が入力されているため、削除してから入力する
			await phone.fill("");
			await scene.type(phone, "090-0000-0009");
			await scene.tap(button(dialog, "再送信する"), {
				wait: page.getByTestId("reservation-messages").getByRole("listitem").nth(2),
			});
			scene.say("再送信の結果も、同じ欄に記録します");
			await scene.zoom(section);
			scene.hold(2.6);
			await scene.still("再送信の記録が加わり、未達の表示は消える。", section);
		};
	},
};

export const SETUP_FLOWS = { signUp, storeSetup, floorSetup, dishNew, reseat, tableChange, guestMessages };
