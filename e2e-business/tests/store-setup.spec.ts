import type { Page } from "@playwright/test";
import type { ImportContext, ImportJobDetail, ImportPreview } from "@shared/contracts/imports";
import { expectAccessible, expectTidy } from "../support/checks";
import { claiming, disputed, openSetup, waitingCode } from "../support/storeSetup";
import type { SetupKind } from "../support/storePage";
import { STORE_ID } from "../support/store";
import { expect, NETWORK_NOISE, test, TODAY } from "../support/test";

/** 店の登録と設定・運営の審査。状態ごとに開いて、はみ出し・押す大きさ・読み上げを見る */
type State = SetupKind | "error" | "offline" | "forbidden";
const store = `/app/${STORE_ID}`;
const ERROR = "システムの障害のため";
const OFFLINE = "インターネットに接続されていません";
const FORBIDDEN = /権限|この画面を利用できません/;
const REST = { error: ERROR, offline: OFFLINE, forbidden: FORBIDDEN };
const SCREENS: readonly { name: string; path: string; see: Partial<Record<State, string | RegExp>> }[] = [
	{ name: "shop-page", path: `${store}/page`, see: { full: "申請状況", bare: "登録状況", ...REST } },
	{ name: "shop-basic", path: `${store}/page/basic`, see: { full: "連絡先", bare: "連絡先", ...REST } },
	{ name: "shop-hours", path: `${store}/page/hours`, see: { full: "11:30", bare: "曜日ごとの時間", ...REST } },
	{ name: "shop-calendar", path: `${store}/page/calendar`, see: { full: "年末年始", bare: "祝日の営業", ...REST } },
	{ name: "shop-links", path: `${store}/links`, see: { full: "レジ横の QR", bare: "予約ページの URL", ...REST } },
	{
		name: "shop-verify",
		path: `${store}/verify`,
		see: { full: "本人確認は完了しています", bare: "営業許可証などの書類を提出する", ...REST },
	},
	{ name: "settings", path: `${store}/settings`, see: { full: "受付人数・受付締切・滞在時間・確定方法" } },
	{ name: "reception", path: `${store}/settings/reception`, see: { full: "予約の確定", bare: "予約の確定", ...REST } },
	{ name: "floor", path: `${store}/settings/floor`, see: { full: "窓ぎわのテーブル 1 番", bare: /卓/, ...REST } },
	{
		name: "start",
		path: `/app/start?store=${STORE_ID}`,
		see: { full: "公開する", bare: "店舗の本人確認", error: ERROR, offline: OFFLINE },
	},
	{
		name: "ops-verifications",
		path: "/ops",
		see: { full: "書類を開く", bare: "要対応の申請はありません", error: ERROR, offline: OFFLINE },
	},
	{
		name: "ops-requests",
		path: "/ops/reviews",
		see: { full: "申請した会社", bare: "要対応の申請はありません", error: ERROR },
	},
];
const isShooting = !!process.env.SHOTS;
const shoot = async (page: Page, project: string, shot: string) => {
	await page.evaluate(() => document.fonts.ready);
	if (isShooting)
		await page.screenshot({
			path: `shots/${shot.replace("/", `/${project}-`)}.png`,
			animations: "disabled",
			fullPage: true,
		});
};
const inspect = async (page: Page, project: string, shot: string) => {
	await shoot(page, project, shot);
	await expectTidy(page);
	await expectAccessible(page);
};

/** 選択肢（option）の文字は画面に見えていないので除く */
const seen = (page: Page, text: string | RegExp) => page.getByText(text).filter({ visible: true }).first();

for (const screen of SCREENS) {
	for (const [key, text] of Object.entries(screen.see)) {
		const state = key as State;
		for (const theme of state === "full" ? (["light", "dark"] as const) : (["light"] as const)) {
			test(`${screen.name} / ${state}${theme === "dark" ? " / 暗い画面" : ""}`, async ({
				page,
				context,
				guard,
			}, info) => {
				if (["error", "offline", "forbidden"].includes(state)) guard.allow(NETWORK_NOISE);
				await openSetup(page, {
					kind: state === "bare" ? "bare" : "full",
					permissions: state === "forbidden" ? [] : undefined,
					isBroken: state === "error",
					isOperator: screen.path.startsWith("/ops"),
					theme,
				});
				await page.goto(screen.path);
				if (state === "offline") {
					await expect(seen(page, screen.see.full!)).toBeVisible();
					// 代用の API は切断後も応答し、画面が接続中と判断してしまう。応答も止める
					await page.route("**/v1/**", (route) => route.abort("internetdisconnected"));
					// 切断の直前に送った要求の応答が後から届くことがあるため、表示されるまで切断し直す
					await expect(async () => {
						await context.setOffline(false);
						await context.setOffline(true);
						await expect(seen(page, text)).toBeVisible({ timeout: 8_000 });
					}).toPass({ timeout: 30_000 });
				}
				await expect(seen(page, text)).toBeVisible({ timeout: 20_000 });
				await inspect(page, info.project.name, `${screen.name}/${state}${theme === "dark" ? "-dark" : ""}`);
			});
		}
	}
}

const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true }).click();

test("店を名前で探す。無ければ新しい店として申し込む入口が出る", async ({ page }, info) => {
	await openSetup(page, { kind: "bare" });
	await page.goto("/app/start");
	const box = page.getByRole("textbox", { name: "店舗名または電話番号" });
	await box.fill("灯り");
	await expect(page.getByText("灯り 梅田")).toBeVisible();
	await inspect(page, info.project.name, "start/found");
	await box.fill("無い店");
	await expect(page.getByText("見つかりませんでした")).toBeVisible();
	await inspect(page, info.project.name, "start/not-found");
});

test("お試しの電話の番号を入れて、本人確認を送る", async ({ page }, info) => {
	const { sent } = await openSetup(page, { kind: "bare", answers: { "GET /verification": waitingCode } });
	await page.goto(`${store}/verify`);
	await expect(page.getByText("402913")).toBeVisible();
	await inspect(page, info.project.name, "shop-verify/code");
	await page.getByRole("textbox", { name: "6桁の確認コード" }).fill("４０２９１３");
	await press(page, "確認する");
	await expect.poll(() => sent.at(-1)?.body).toEqual({ code: "402913" });
});

test("別の会社から登録の申請が出ている間は、確認済みの店舗も書類を提出できる", async ({ page }, info) => {
	const { sent } = await openSetup(page, { answers: { "GET /verification": disputed } });
	await page.goto(`${store}/verify`);
	await expect(page.getByText("別の会社から、この店舗の登録の申請がありました")).toBeVisible();
	await page.locator('input[type="file"]').setInputFiles({
		name: "eigyo-kyokasho.pdf",
		mimeType: "application/pdf",
		buffer: Buffer.from("%PDF-1.7"),
	});
	await inspect(page, info.project.name, "shop-verify/dispute");
	await press(page, "この書類を提出する");
	await expect.poll(() => sent.at(-1)?.path).toContain("/verification/documents");
});

test("別の会社が登録している店舗は、電話での確認を繰り返させず、書類の提出を案内する", async ({ page }, info) => {
	await openSetup(page, { kind: "bare", answers: { "GET /verification": claiming } });
	await page.goto(`${store}/verify`);
	await expect(page.getByText("この店舗は、別の会社がすでに登録しています")).toBeVisible();
	await expect(page.getByRole("button", { name: "書類を選択する" })).toBeVisible();
	await expect(page.getByRole("button", { name: "電話を受ける" })).toHaveCount(0);
	await inspect(page, info.project.name, "shop-verify/claiming");
});

test("閉店した店舗では、受け付けられない操作を出さず、営業再開を申請できる", async ({ page }, info) => {
	const { sent } = await openSetup(page, { isClosed: true, answers: { "POST /closure-requests": {} } });
	await page.goto(`${store}/page`);
	const reopen = page.getByRole("button", { name: "閉店の届け出を取り消す" });
	await expect(reopen).toBeVisible();
	for (const name of ["店名の変更を申請する", "閉店を届け出る", "内容に変更なし", "一時的に非公開にする"]) {
		await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
	}
	await expect(page.getByText("公開中", { exact: true })).toHaveCount(0);
	await expect(page.getByRole("link", { name: /登録する$/ })).toHaveCount(0);
	await expect(page.getByText("ネット受付中", { exact: true })).toHaveCount(0);
	await expect(page.getByText("内容の変更とネット予約の受付はできません")).toBeVisible();
	await inspect(page, info.project.name, "store-setup/closed");
	await reopen.click();
	const sheet = page.getByRole("dialog", { name: "閉店の届け出を取り消す" });
	await sheet.getByLabel("理由").fill("改装が完了したため");
	await sheet.getByRole("button", { name: "申請する" }).click();
	await expect(page.getByText("申請を受け付けました")).toBeVisible();
	expect(sent.at(-1)).toMatchObject({
		path: expect.stringContaining("/closure-requests"),
		body: { kind: "reopening", reason: "改装が完了したため" },
	});
});

test("ほかの人が先に直していたら、黙って上書きせず、どちらを残すか聞く", async ({ page, guard }, info) => {
	guard.allow(NETWORK_NOISE);
	const { sent } = await openSetup(page, { refuse: { "PUT /hours": "EDITED_BY_OTHERS" } });
	await page.goto(`${store}/page/hours`);
	await page.getByRole("switch", { name: /水曜/ }).click();
	await inspect(page, info.project.name, "shop-hours/edit");
	await press(page, "保存する");
	await expect(page.getByRole("button", { name: "最新の内容を読み込む" })).toBeVisible();
	await inspect(page, info.project.name, "shop-hours/conflict");
	expect(sent[0]).toMatchObject({ method: "PUT", body: { revision: "r1" } });
});

test("満席時の短い滞在時間と、配席を確定する時刻を設定すると、業務への影響を示して保存する", async ({ page }, info) => {
	const { sent } = await openSetup(page, {});
	await page.goto(`${store}/settings/reception`);
	const second = page.getByRole("combobox", { name: "2行目の満席時の滞在" });
	await expect(second).toHaveValue("none");
	// 通常の滞在時間（150 分）より短い時間だけを選択できる
	await expect(second.locator("option").last()).toHaveText("満席時は120分");
	await second.selectOption({ label: "満席時は120分" });
	await expect(
		page
			.getByText("満席の時刻でも、短い滞在時間で入る席があれば、お客様に案内します。")
			.filter({ visible: true })
			.first(),
	).toBeVisible();
	await second.evaluate((element) => element.scrollIntoView({ block: "center" }));
	await shoot(page, info.project.name, "shop-reception/short-stay");
	// 欄の一部が上の帯に隠れていると、押す範囲が小さいと判定される。先頭に戻してから見る
	await page.getByRole("heading", { level: 1 }).scrollIntoViewIfNeeded();
	await expectTidy(page);
	await expectAccessible(page);
	// 通常の滞在時間を短くして逆転したら、案内を外す
	const first = page.getByRole("combobox", { name: "1行目の満席時の滞在" });
	await expect(first).toHaveValue("90");
	await page.getByRole("combobox", { name: "1行目の滞在時間", exact: true }).selectOption({ label: "90分" });
	await expect(first).toHaveValue("none");

	const freeze = page.getByRole("combobox", { name: "確定する時刻" });
	await expect(freeze).toHaveValue("120");
	await expect(
		page.getByText(/来店中のお客様の滞在が延びて次の予約と重なる場合は、.*次の予約の席を自動で移動し/),
	).toBeVisible();
	await expect(page.getByText(/この時刻に配席の確認を通知します/)).toBeVisible();
	await expect(page.getByRole("link", { name: "確定する方法を確認する" })).toHaveAttribute(
		"href",
		`${store}/seating#mode`,
	);
	await freeze.selectOption({ label: "開店の4時間前" });
	await expect(
		page.getByText("配席の確定が早くなり、確定後に受ける予約では").filter({ visible: true }).first(),
	).toBeVisible();
	await freeze.scrollIntoViewIfNeeded();
	await shoot(page, info.project.name, "shop-reception/seating");
	await press(page, "保存する");
	await expect.poll(() => sent.length).toBe(1);
	expect(sent[0]).toMatchObject({
		method: "PUT",
		body: {
			freezeMinutesBeforeOpen: 240,
			durations: [
				{ durationMinutes: 90, shortMinutes: null },
				{ durationMinutes: 150, shortMinutes: 120 },
			],
		},
	});
});

test("配席の画面のリンクで受付設定を開くと、配席を確定する時刻の位置まで表示する（#2298）", async ({ page }) => {
	await openSetup(page, {});
	await page.goto(`${store}/settings/reception#freeze`);
	await expect(page.getByRole("heading", { name: "配席の確定" })).toBeInViewport({ timeout: 20_000 });
	await expect(page.getByRole("combobox", { name: "確定する時刻" })).toBeInViewport({ ratio: 1 });
	// 前の項目の途中ではなく、該当する項目を画面の上のほうに表示する
	const { y } = (await page.getByRole("heading", { name: "配席の確定" }).boundingBox())!;
	expect(y).toBeLessThan(page.viewportSize()!.height / 2);
});

test("予約がある日を休みにするときは、連絡が要る組を先に見せる", async ({ page }, info) => {
	const impact = {
		count: 2,
		covers: 6,
		reservations: [
			{
				id: "a",
				serviceDate: "2026-12-25",
				startMs: Date.parse("2026-12-25T18:00:00+09:00"),
				partySize: 4,
				guestName: "清水 由美子（株式会社みほん商事 総務部）",
				phoneTail: "0042",
				status: "confirmed",
			},
			{
				id: "b",
				serviceDate: "2026-12-25",
				startMs: Date.parse("2026-12-25T19:30:00+09:00"),
				partySize: 2,
				guestName: null,
				phoneTail: null,
				status: "confirmed",
			},
		],
	};
	const { sent } = await openSetup(page, { answers: { "POST /special-days/impact": impact } });
	await page.goto(`${store}/page/calendar`);
	await page
		.getByRole("button", { name: /^12\/25|25日/ })
		.first()
		.click();
	await inspect(page, info.project.name, "shop-calendar/day");
	await page
		.getByRole("dialog")
		.getByRole("button", { name: /保存|確認/ })
		.last()
		.click();
	await expect(page.getByText(/清水 由美子/)).toBeVisible();
	await inspect(page, info.project.name, "shop-calendar/impact");
	expect(sent.map((row) => row.path.split("/").slice(-2).join("/"))).toEqual(["special-days/impact"]);
});

test("運営: 理由を選んで差し戻す", async ({ page }, info) => {
	const { sent } = await openSetup(page, { isOperator: true });
	await page.goto("/ops");
	await page.getByRole("button", { name: "差し戻す" }).first().click();
	await page.getByRole("combobox", { name: "差し戻しの理由" }).selectOption({ label: "店名の不一致" });
	await inspect(page, info.project.name, "ops-verifications/reject");
	await page.getByRole("button", { name: "差し戻す" }).first().click();
	await expect.poll(() => sent.at(-1)?.body).toMatchObject({ decision: "reject", rejectCode: "name_mismatch" });
});

test("運営でない人には、運営の画面があることも教えない", async ({ page }) => {
	await openSetup(page);
	await page.goto("/ops");
	await expect(page.getByText("ページが見つかりません")).toBeVisible();
});

test("ランチのメニュー全体の提供を、確認してから停止し、再開できる", async ({ page }) => {
	const { sent } = await openSetup(page);
	await page.goto(`${store}/page`);
	const slots = page.getByRole("list", { name: "メニュー全体の提供" }).getByRole("listitem");
	await expect(slots).toContainText(["提供中", "提供中"]);
	await page.getByRole("button", { name: "ランチのメニューの提供を停止する" }).click();
	const dialog = page.getByRole("alertdialog", { name: "ランチのメニューの提供を停止しますか？" });
	await expect(dialog).toContainText("再開するまで停止したままです");
	expect(sent).toHaveLength(0);
	await dialog.getByRole("button", { name: "停止する" }).click();
	await expect(seen(page, "ランチのメニューの提供を停止しました")).toBeVisible();
	await expect(slots).toContainText(["停止中", "提供中"]);
	expect(sent.at(-1)).toMatchObject({ method: "PUT", body: { slot: "lunch", isPaused: true } });
	await expectTidy(page);
	await expectAccessible(page);
	await page.getByRole("button", { name: "ランチのメニューの提供を再開する" }).click();
	await expect(seen(page, "ランチのメニューの提供を再開しました")).toBeVisible();
	await expect(slots).toContainText(["提供中", "提供中"]);
});

test("公開の権限が無い担当者には、メニュー全体の提供の状態だけを示す", async ({ page }) => {
	await openSetup(page, { permissions: ["store_profile:write", "reservation:read"] });
	await page.goto(`${store}/page`);
	await expect(page.getByRole("list", { name: "メニュー全体の提供" })).toContainText("提供中");
	await expect(page.getByRole("button", { name: /のメニューの提供を停止する$/ })).toHaveCount(0);
});

test("データの取り込みでは料理を選択できず、料理をまとめて登録する画面へ移動できる", async ({ page }) => {
	const context: ImportContext = {
		today: TODAY,
		timeZone: "Asia/Tokyo",
		dayEndHour: 29,
		areaCode: "03",
		courses: [],
		tables: [],
		defaultStartMinute: 1080,
		lastColumnMaps: {},
		canImportMenus: true,
		isPractice: false,
	};
	await openSetup(page, { answers: { "GET /imports/context": context, "GET /imports": [] } });
	await page.goto(`${store}/settings/import`);
	await expect(page.getByRole("radio")).toHaveCount(3);
	await expect(page.getByRole("radio", { name: /料理/ })).toHaveCount(0);
	await expectTidy(page);
	await expectAccessible(page);
	// 料理の表を選択した場合も、登録する画面を案内する
	await page
		.locator("input[type=file]")
		.first()
		.setInputFiles({
			name: "menu.csv",
			mimeType: "text/csv",
			buffer: Buffer.from("見出し,料理名,価格\n揚げ物,鶏の唐揚げ,680\n"),
		});
	await expect(seen(page, /このファイルは「料理」の内容の可能性があります/)).toBeVisible();
	await page.getByRole("link", { name: "料理をまとめて登録する" }).first().click();
	await page.getByRole("alertdialog").getByRole("button", { name: "取り込みを中止する" }).click();
	await expect(page).toHaveURL(/\/menus\/import$/);
});

test("予約の取り込みの結果に、店舗の変更を残した予約と項目を表示する", async ({ page }) => {
	const context: ImportContext = {
		today: TODAY,
		timeZone: "Asia/Tokyo",
		dayEndHour: 29,
		areaCode: null,
		courses: [],
		tables: [],
		defaultStartMinute: 1080,
		lastColumnMaps: {},
		canImportMenus: false,
		isPractice: false,
	};
	const summary = {
		dataRows: 3,
		create: 0,
		updated: 3,
		unchanged: 0,
		intoRow: 0,
		skip: 0,
		ask: 0,
		skippedBy: {},
		keptFields: 0,
		isBalanced: true,
		isReady: true,
	} as unknown as ImportPreview["summary"];
	const preview: ImportPreview = {
		planKey: "plan",
		summary,
		asks: [],
		menuChecks: [],
		samples: [],
		newGuests: 0,
		missing: 0,
		needsTaxAnswer: false,
	};
	const startMs = Date.parse(`${TODAY}T18:00:00+09:00`);
	const job: ImportJobDetail = {
		id: "0193b3c0-0000-7000-8000-0000000000f1",
		kind: "future_reservations",
		status: "done",
		isReverting: false,
		fileName: "reservations.csv",
		createdMs: startMs,
		finishedMs: startMs,
		summary,
		progress: null,
		failedRows: 0,
		revertUntilMs: null,
		failures: [],
		unpublishedItems: 0,
		keptRows: 2,
		kept: [
			{
				rowNo: 2,
				name: "見本 花子",
				booking: { serviceDate: TODAY, startMs },
				fields: ["serviceDate", "startMinute", "startMs", "partySize", "guestId"],
			},
			{ rowNo: 4, name: null, booking: { serviceDate: TODAY, startMs }, fields: ["tableIds"] },
		],
		revertKeptRows: 0,
		revertKept: [],
	};
	const answers: Record<string, unknown> = {
		"GET /imports/context": context,
		"GET /imports": [],
		"POST /imports": job,
		[`POST /imports/${job.id}/preview`]: preview,
		[`POST /imports/${job.id}/run`]: job,
		[`GET /imports/${job.id}`]: job,
	};
	await openSetup(page, { answers });
	await page.goto(`${store}/settings/import`);
	await page.getByRole("radio", { name: /今後の予約/ }).click();
	await page
		.locator("input[type=file]")
		.first()
		.setInputFiles({
			name: "reservations.csv",
			mimeType: "text/csv",
			buffer: Buffer.from(`予約番号,予約日,時間,人数,お名前\nA-1,${TODAY},18:00,2,見本 花子\n`),
		});
	await page.getByRole("button", { name: "次へ進む" }).click();
	await page.getByRole("button", { name: "次へ進む" }).click();
	await page.getByRole("checkbox").click();
	answers["GET /imports"] = [job];
	await page.getByRole("button", { name: "3件を登録する" }).click();
	await expect(seen(page, "2件は、店舗が変更した項目をファイルの値で上書きしませんでした。")).toBeVisible();
	await expect(seen(page, /^2行目 見本 花子 .+18:00: 日付、時刻、人数、顧客$/)).toBeVisible();
	await expect(seen(page, /^4行目 お名前なし .+18:00: テーブル$/)).toBeVisible();
	if (process.env.SHOTS) {
		await page.screenshot({ path: `shots/imports/${test.info().project.name}-kept.png`, animations: "disabled" });
	}
	await expectTidy(page);
	await expectAccessible(page);

	// #2405 取り消したときに、店舗の変更を残したもの・使用中のため残したもの
	const reverted: ImportJobDetail = {
		...job,
		kind: "menus",
		status: "reverted",
		fileName: "menu.csv",
		keptRows: 0,
		kept: [],
		revertKeptRows: 2,
		revertKept: [
			{ rowNo: 2, name: "季節の前菜の盛り合わせ", booking: null, fields: ["price", "description"] },
			{ rowNo: 5, name: "本日の魚料理", booking: null, fields: [] },
		],
	};
	answers["GET /imports"] = [reverted];
	answers[`GET /imports/${job.id}`] = reverted;
	await page.goto(`${store}/settings/import`);
	await expect(seen(page, "店舗が変更した、または使用中の2件は、取り消さずに残しました")).toBeVisible();
	await page.getByRole("button", { name: "残した内容" }).click();
	const dialog = page.getByRole("dialog", { name: "残した内容" });
	await expect(dialog).toContainText(/2行目 季節の前菜の盛り合わせ: .*説明/);
	await expect(dialog).toContainText("5行目 本日の魚料理: 使用中");
	if (process.env.SHOTS) {
		await page.screenshot({
			path: `shots/imports/${test.info().project.name}-revert-kept.png`,
			animations: "disabled",
		});
	}
	await expectTidy(page);
	await expectAccessible(page);
});
