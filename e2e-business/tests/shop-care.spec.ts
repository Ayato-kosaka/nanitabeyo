import type { Locator, Page } from "@playwright/test";
import type { StoreCourse } from "@shared/contracts/courses";
import { BUSINESS_PERMISSIONS, type BusinessPermission } from "@shared/domain/permissions";
import { expectAccessible, expectTidy } from "../support/checks";
import { shopData } from "../support/shop";
import {
	commentOf,
	DISH,
	guestPostOf,
	openCare,
	reportOf,
	reviewOf,
	videoOf,
	type FakeCare,
} from "../support/shopCare";
import { openStore, STORE_ID } from "../support/store";
import { openSetup } from "../support/storeSetup";
import { expect, NETWORK_NOISE, test } from "../support/test";

/** #2379 投稿・SNS のアカウント・口コミの返信・修正依頼・店舗ページの公開・コース */
type Shop = { care: FakeCare; go: (path: string) => Promise<unknown> };
async function openShop(page: Page, options: Parameters<typeof openStore>[1] = {}): Promise<Shop> {
	const store = await openStore(page, options);
	const care = await openCare(page);
	return { care, go: (path) => page.goto(store.root + path) };
}
const toast = (page: Page, text: string | RegExp) => page.getByText(text).filter({ visible: true }).first();
const button = (area: Page | Locator, name: string | RegExp) =>
	area.getByRole("button", { name, exact: typeof name === "string" });
/** 見出しの付いた区画 */
const section = (page: Page, name: string) => page.locator("section", { has: page.getByRole("heading", { name }) });
const held = (page: Page) => section(page, "お客様に表示していない投稿");

test.describe("SNS アカウント", () => {
	test("基本情報の連絡先に続けて表示し、追加と削除をその場で保存する", async ({ page }) => {
		const { care, go } = await openShop(page);
		await go("/page/basic");
		const area = section(page, "連絡先");
		await expect(area.getByRole("heading", { name: "SNS アカウント" })).toBeVisible();
		await expect(area.getByText("登録しているアカウントはありません。")).toBeVisible();
		await expect(area.getByText(/追加と削除は、操作した時点で保存されます/)).toBeVisible();
		await button(area, "アカウントを追加する").click();
		const sheet = page.getByRole("dialog", { name: "SNS アカウントを追加" });
		await sheet.getByLabel("アカウント名または URL").fill("@izakaya_mihon");
		await button(sheet, "アカウントを追加する").click();
		await expect(toast(page, "@izakaya_mihon を追加しました")).toBeVisible();
		await expect(area.getByRole("list", { name: "SNS アカウント" })).toContainText("@izakaya_mihon");
		// 保存の帯は表示しない
		await expect(button(page, "保存する")).toBeHidden();
		await expectTidy(page);
		await button(area, "@izakaya_mihon のその他の操作").click();
		await page.getByRole("menuitem", { name: "削除する" }).click();
		const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
		await expect(dialog.getByText(/店舗ページのリンクが表示されなくなります/)).toBeVisible();
		await button(dialog, "削除する").click();
		await expect(area.getByText("登録しているアカウントはありません。")).toBeVisible();
		expect(care.received.map(({ method, path }) => [method, path.split("?")[0]])).toEqual([
			["POST", "/social-accounts"],
			["DELETE", "/social-accounts"],
		]);
	});
});

test.describe("追加した投稿", () => {
	test("表示していない投稿を先頭にまとめ、理由と次の操作を示す。表示中の件数に含めない", async ({ page }) => {
		const { care, go } = await openShop(page);
		care.videos = [
			videoOf(1, { menuItemIds: [DISH.first] }),
			videoOf(2),
			videoOf(3, { draftReason: "item_deleted", dishName: null, dishCategoryId: null }),
			videoOf(4, { draftReason: "no_category", dishName: null, menuItemIds: [DISH.uncategorized] }),
			videoOf(5, { draftReason: "no_category", dishName: null, dishCategoryId: null }),
			videoOf(6, { draftReason: "stopped" }),
			videoOf(7, { draftReason: "by_author" }),
			videoOf(8, { playback: "not_playable" }),
			videoOf(9, { menuItemIds: [DISH.hidden] }),
		];
		await go("/videos");
		await expect(page.getByRole("tab")).toHaveText(["追加した投稿", "お客様の投稿"]);
		await expect(section(page, "お客様に表示中の投稿")).toContainText("2件");
		await expect(held(page).getByText("7件", { exact: true })).toBeVisible();
		const rows = held(page).getByRole("listitem");
		await expect(rows).toHaveCount(7);
		for (const [index, reason, action] of [
			[0, /関連付けた料理を削除したため、表示していません。公開中の料理を選択すると/, "料理を選択する"],
			[1, /の料理の種類を設定して公開すると、表示を再開します/, "料理の種類を設定する"],
			[2, /料理の種類を選択すると、表示を再開します/, "料理を選択する"],
			[3, /運営が掲載を停止しました/, "運営に問い合わせる"],
			[4, /投稿者の選択を優先します/, null],
			[5, /埋め込みが許可されていないため/, null],
			[6, /関連付けた料理をお客様に表示していないため/, "料理の設定を開く"],
		] as const) {
			const row = rows.nth(index);
			await expect(row.getByText(reason)).toBeVisible();
			if (action) await expect(row.getByText(action, { exact: true })).toBeVisible();
			await expect(row.getByText("削除する", { exact: true })).toBeVisible();
		}
		await expect(rows.nth(1).getByRole("link", { name: /料理の種類を設定する/ })).toHaveAttribute(
			"href",
			`/app/${STORE_ID}/menus/${DISH.uncategorized}`,
		);
		await expectTidy(page);
		await expectAccessible(page);
	});

	test("料理を削除した投稿は、料理を選択すると登録し直す", async ({ page }) => {
		const { care, go } = await openShop(page);
		const draft = videoOf(1, { draftReason: "item_deleted", dishName: null, dishCategoryId: null });
		care.videos = [draft];
		await go("/videos");
		await button(held(page), /料理を選択する$/).click();
		const sheet = page.getByRole("dialog", { name: "料理を選択する" });
		await button(sheet, "登録する").click();
		await expect(sheet.getByText("料理を選択してください", { exact: true })).toBeVisible();
		await sheet.getByRole("checkbox", { name: /刺身の盛り合わせ/ }).click({ force: true });
		await button(sheet, "登録する").click();
		await expect(toast(page, "投稿を登録しました")).toBeVisible();
		await expect(held(page)).toBeHidden();
		expect(care.received).toEqual([
			{ method: "PATCH", path: `/videos/${draft.id}`, body: { menuItemIds: [DISH.first] } },
		]);
	});

	test("登録し直しの通知は、非公開の料理を選択した場合と、店舗ページが非公開の場合に、表示されると書かない", async ({
		page,
	}) => {
		const { care, go } = await openShop(page);
		care.videos = [1, 2].map((n) => videoOf(n, { draftReason: "item_deleted", dishName: null, dishCategoryId: null }));
		const register = async (dish: RegExp) => {
			await button(held(page), /料理を選択する$/)
				.first()
				.click();
			const sheet = page.getByRole("dialog", { name: "料理を選択する" });
			await sheet.getByRole("checkbox", { name: dish }).click({ force: true });
			await button(sheet, "登録する").click();
		};
		await go("/videos");
		await register(/焼き鳥の盛り合わせ/);
		await expect(
			toast(page, "投稿を保存しました。お客様には表示していません。理由を一覧で確認してください"),
		).toBeVisible();
		await expect(held(page).getByText(/関連付けた料理をお客様に表示していないため/)).toBeVisible();
		await expect(page.getByText(/お客様に表示されます/)).toHaveCount(0);

		care.page = { ...care.page, isPublished: false, isPublic: false };
		await page.reload();
		await register(/刺身の盛り合わせ/);
		await expect(toast(page, "投稿を登録しました")).toBeVisible();
		await expect(page.getByText(/店舗ページが非公開のため、追加した投稿はお客様に表示されていません/)).toBeVisible();
		await expect(page.getByText(/お客様に表示されます/)).toHaveCount(0);
	});

	test("すべての料理から外すと削除と同じ結果になることを、保存の前に示す", async ({ page }) => {
		const { care, go } = await openShop(page);
		care.videos = [videoOf(1, { menuItemIds: [DISH.first] })];
		await go("/videos");
		await button(page, /投稿を編集する$/).click();
		const sheet = page.getByRole("dialog", { name: "投稿を編集" });
		await sheet.getByRole("checkbox", { name: /刺身の盛り合わせ/ }).click({ force: true });
		await button(sheet, "保存する").click();
		await expect(page.getByText(/削除と同じ結果になります。お客様が「食べたい」に保存した投稿と/)).toBeVisible();
		await button(page, "外す").click();
		await expect(toast(page, "投稿を削除しました")).toBeVisible();
		await expect(page.getByText("追加した投稿はありません")).toBeVisible();
	});

	test("運営が掲載を停止した投稿を追加した場合は、その理由を URL の欄に示す", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const { care, go } = await openShop(page);
		await go("/videos");
		await button(page, "投稿を追加する").click();
		const sheet = page.getByRole("dialog", { name: "投稿を追加" });
		await sheet.getByLabel("投稿の URL").fill("https://www.instagram.com/p/stopped/");
		await button(sheet, "内容を確認する").click();
		care.refuse["POST /videos"] = { status: 422, code: "VIDEO_NOT_SUPPORTED", details: { reason: "stopped" } };
		await button(sheet, "追加する").click();
		await expect(sheet.getByText(/運営が掲載を停止した投稿のため、追加できません/)).toBeVisible();
		await expect(sheet.getByLabel("投稿の URL")).toHaveValue("https://www.instagram.com/p/stopped/");
	});

	test("本人確認の前と、店舗ページが非公開の間は、表示中と書かない", async ({ page }) => {
		const { care, go } = await openShop(page);
		care.canPublish = false;
		care.videos = [videoOf(1, { draftReason: "pending" }), videoOf(2, { draftReason: "item_deleted" })];
		await go("/videos");
		await expect(section(page, "本人確認の完了後に表示する投稿")).toContainText("1件");
		await expect(page.getByText(/公開中の料理を選択すると、本人確認の完了後に表示します/)).toBeVisible();
		await expect(page.getByText("お客様に表示中の投稿")).toBeHidden();
		care.canPublish = true;
		care.videos = [videoOf(1)];
		care.page = { ...care.page, isPublished: false, isPublic: false };
		await page.reload();
		await expect(page.getByText(/店舗ページが非公開のため、追加した投稿はお客様に表示されていません/)).toBeVisible();
		await expect(page.getByText("お客様に表示中の投稿")).toBeHidden();
	});
});

test.describe("お客様の投稿", () => {
	const linkedSection = (page: Page) => section(page, "料理に関連付けたお客様の投稿");

	test("料理に関連付けると、「追加した投稿」に区別して表示する。関連付けの変更と取り消しを行える", async ({ page }) => {
		const { care, go } = await openShop(page);
		const post = guestPostOf(1);
		care.guestPosts = [post, guestPostOf(2)];
		await go("/videos");
		await page.getByRole("tab", { name: "お客様の投稿" }).click();
		await button(page, /の投稿を料理に関連付ける$/)
			.first()
			.click();
		const sheet = page.getByRole("dialog", { name: "料理に関連付ける" });
		await expect(sheet.getByText(/「追加した投稿」にも表示され、そこから取り消せます/)).toBeVisible();
		await sheet.getByRole("checkbox", { name: /刺身の盛り合わせ/ }).click({ force: true });
		await button(sheet, "料理に関連付ける").click();
		await expect(toast(page, "投稿を「刺身の盛り合わせ」に関連付けました")).toBeVisible();
		await expect(page.getByText("関連付け済み: 刺身の盛り合わせ")).toHaveCount(1);

		await page.getByRole("tab", { name: "追加した投稿" }).click();
		await expect(linkedSection(page).getByText("1件", { exact: true })).toBeVisible();
		await expect(section(page, "お客様に表示中の投稿")).toHaveCount(0);
		await expectTidy(page);
		await expectAccessible(page);
		await button(linkedSection(page), "刺身の盛り合わせの投稿の関連付けを変更する").click();
		const editor = page.getByRole("dialog", { name: "関連付けを変更" });
		await expect(button(editor, "削除する")).toHaveCount(0);
		await editor.getByRole("checkbox", { name: /本日の焼き魚/ }).click({ force: true });
		await editor.getByRole("checkbox", { name: /刺身の盛り合わせ/ }).click({ force: true });
		await button(editor, "保存する").click();
		await expect(toast(page, "保存しました")).toBeVisible();

		await button(linkedSection(page), /の投稿の関連付けを変更する$/).click();
		await button(editor, "関連付けを取り消す").click();
		await expect(toast(page, "関連付けを取り消しました。お客様の投稿としての表示は変わりません")).toBeVisible();
		await expect(page.getByText("追加した投稿はありません")).toBeVisible();
		expect(care.received.map(({ method, path }) => `${method} ${path}`)).toEqual([
			`PUT /menu-items/${DISH.first}/posts/${post.id}`,
			`PUT /menu-items/${DISH.grilled}/posts/${post.id}`,
			`DELETE /menu-items/${DISH.first}/posts/${post.id}`,
			`DELETE /menu-items/${DISH.grilled}/posts/${post.id}`,
		]);
	});

	test("料理や店舗ページが非公開でも、お客様の投稿は、表示していない投稿に含めない", async ({ page }) => {
		const { care, go } = await openShop(page);
		care.videos = [videoOf(1, { isGuestPost: true, menuItemIds: [DISH.hidden] })];
		care.page = { ...care.page, isPublished: false, isPublic: false };
		await go("/videos");
		await expect(linkedSection(page).getByText("1件", { exact: true })).toBeVisible();
		await expect(linkedSection(page).getByText(/非公開にしても、投稿の表示は変わりません/)).toBeVisible();
		await expect(held(page)).toHaveCount(0);
	});

	test("お客様が先に登録した投稿の URL を追加した場合は、表示する場所を案内する", async ({ page }) => {
		const { care, go } = await openShop(page);
		care.guestUrls = ["https://www.instagram.com/p/guest/"];
		await go("/videos");
		await button(page, "投稿を追加する").click();
		const sheet = page.getByRole("dialog", { name: "投稿を追加" });
		await sheet.getByLabel("投稿の URL").fill("https://www.instagram.com/p/guest/");
		await button(sheet, "内容を確認する").click();
		await sheet.getByRole("checkbox", { name: /刺身の盛り合わせ/ }).click({ force: true });
		await button(sheet, "追加する").click();
		await expect(
			toast(page, /選択した料理に関連付けました。.*「料理に関連付けたお客様の投稿」に表示しています/),
		).toBeVisible();
		await expect(linkedSection(page).getByText("1件", { exact: true })).toBeVisible();
	});
});

test.describe("口コミとコメント", () => {
	const review = reviewOf(1, { reply: { body: "ありがとうございます。", isPublished: true, updatedMs: 0, lockNo: 0 } });

	test("お客様のコメントがある口コミにだけ入口を示し、古い順に表示して、返信・削除・通報を行う", async ({ page }) => {
		const { care, go } = await openShop(page);
		care.voices = [review, reviewOf(2), reviewOf(3, { kind: "post", rating: null })];
		care.comments = {
			[review.id]: [
				commentOf(1),
				commentOf(2, {
					isStore: true,
					authorName: null,
					replyToId: commentOf(1).id,
					body: "8 名様までご利用いただけます。",
				}),
				commentOf(3),
			],
		};
		await go("/voices");
		await expect(button(page, /^お客様のコメント/)).toHaveCount(1);
		await expect(page.getByText("写真・動画の投稿には返信できません。返信できるのは口コミのみです。")).toHaveCount(1);
		await button(page, "お客様のコメント 2件").click();
		const sheet = page.getByRole("dialog", { name: "お客様のコメントと返信" });
		const rows = sheet.getByRole("list", { name: "お客様のコメントと返信" }).getByRole("listitem");
		await expect(rows).toHaveCount(3);
		await expect(rows.nth(0)).toContainText("個室はありますか（1）");
		await expect(rows.nth(1)).toContainText("店舗からの返信");
		await expect(rows.nth(1)).toContainText("質問した利用者 1への返信");
		await expectTidy(page);
		await expectAccessible(page);

		await button(rows.nth(2), /返信する$/).click();
		const reply = page.getByRole("dialog", { name: "コメントに返信" });
		await expect(
			reply.getByText("返信は店舗ページで公開され、すべての利用者が閲覧できます。", { exact: false }),
		).toBeVisible();
		await reply.getByRole("textbox").fill("はい、2 室ございます。");
		await button(reply, "内容を確認する").click();
		await button(reply, "公開する").click();
		await expect(toast(page, "返信を公開しました")).toBeVisible();
		await expect(rows).toHaveCount(4);
		await expect(rows.nth(3)).toContainText("はい、2 室ございます。");

		await button(rows.nth(1), "返信を削除する").click();
		await button(
			page.getByRole("dialog", { name: /返信を削除しますか/ }).or(page.getByRole("alertdialog")),
			"返信を削除する",
		).click();
		await expect(rows).toHaveCount(3);

		await button(rows.nth(0), /通報する$/).click();
		await page.getByRole("radio").first().click({ force: true });
		await button(page.getByRole("dialog"), "通報する").click();
		await expect(rows.nth(0)).toContainText("通報済み");
		expect(care.received.map(({ method, path }) => `${method} ${path}`)).toEqual([
			`POST /voices/comment/${commentOf(3).id}/replies`,
			`DELETE /voices/comment/${commentOf(2).id}`,
			`POST /voices/comment/${commentOf(1).id}/flag`,
		]);
	});

	test("お客様のコメントが削除された後も、コメントへの店舗の返信を表示し、削除できる", async ({ page }) => {
		const { care, go } = await openShop(page);
		const direct = commentOf(1, { isStore: true, authorName: null, body: "ありがとうございます。" });
		const left = commentOf(2, {
			isStore: true,
			authorName: null,
			replyToId: commentOf(9).id,
			body: "8 名様までご利用いただけます。",
		});
		care.voices = [review, reviewOf(2), reviewOf(3)];
		// 1 件目は口コミへの返信だけで、一覧に表示済み。3 件目は、続きのページだけにお客様のコメントがある
		care.comments = { [review.id]: [direct], [reviewOf(2).id]: [left] };
		care.nextComments = { [reviewOf(3).id]: [commentOf(5)] };
		await go("/voices");
		const entries = button(page, "お客様のコメントと返信を表示する");
		await expect(entries.first()).toBeVisible();
		// コメントは、画面に近づいた口コミから順に読み込む
		await page.getByText("見本の利用者 3", { exact: true }).scrollIntoViewIfNeeded();
		await expect(entries).toHaveCount(2);
		await expect(button(page, /^お客様のコメント \d/)).toHaveCount(0);
		await entries.first().click();
		const sheet = page.getByRole("dialog", { name: "お客様のコメントと返信" });
		await expect(sheet.getByText(left.body)).toBeVisible();
		await button(sheet, "返信を削除する").click();
		await button(
			page.getByRole("dialog", { name: /返信を削除しますか/ }).or(page.getByRole("alertdialog")),
			"返信を削除する",
		).click();
		await expect(toast(page, "返信を削除しました")).toBeVisible();
		expect(care.received.map(({ method, path }) => `${method} ${path}`)).toEqual([`DELETE /voices/comment/${left.id}`]);
	});

	test("コメントを読み込めなかった口コミには、無いとは示さず、開いて確認できる入口を示す", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const { care, go } = await openShop(page);
		care.voices = [review];
		let isBroken = true;
		await page.route("**/voices/review/*/comments*", (route) =>
			isBroken
				? route.fulfill({ status: 500, json: { success: false, data: null, code: "INTERNAL", errorCode: "INTERNAL" } })
				: route.fallback(),
		);
		await go("/voices");
		await button(page, "お客様のコメントを表示する").click({ timeout: 30_000 });
		const sheet = page.getByRole("dialog", { name: "お客様のコメントと返信" });
		await expect(sheet.getByText(/システムの障害/)).toBeVisible({ timeout: 30_000 });
		isBroken = false;
		await button(sheet, /再読み込み|再試行|再度/).click();
		await expect(sheet.getByText("コメントはありません。")).toBeVisible();
	});

	test("お客様に表示していない返信は、理由を区別して示し、入力の画面でも公開と書かない", async ({ page }) => {
		const { care, go } = await openShop(page);
		care.isReplyShown = false;
		care.voices = [
			reviewOf(1, { reply: { body: "ありがとうございます。", isPublished: false, updatedMs: 0, lockNo: 0 } }),
			reviewOf(2),
		];
		await go("/voices");
		await expect(page.getByText(/お客様にはまだ表示していません。返信は保存され/)).toBeVisible();
		await expect(page.getByText(/に保存（お客様にはまだ表示していません）/)).toBeVisible();
		await button(page, "見本の利用者 2 返信する").click();
		const sheet = page.getByRole("dialog");
		await expect(sheet.getByText(/返信は保存のみ行い、お客様にはまだ表示しません/)).toBeVisible();
		await sheet.getByRole("textbox").fill("お待ちしております。");
		await button(sheet, "内容を確認する").click();
		await expect(button(sheet, "公開する")).toBeHidden();
		await button(sheet, "返信を保存する").click();
		await expect(toast(page, "返信を保存しました。お客様にはまだ表示していません")).toBeVisible();

		care.page = { ...care.page, isPublished: false, isPublic: false };
		await page.reload();
		await expect(page.getByText("店舗ページが非公開のため、店舗からの返信はお客様に表示していません。")).toBeVisible();
		await expect(page.getByRole("link", { name: "店舗ページを開く" })).toBeVisible();

		care.canPublish = false;
		await page.reload();
		await expect(page.getByText("店舗の本人確認が完了すると、口コミに返信できます。")).toBeVisible();
		await expect(page.getByText(/店舗ページが非公開のため/)).toBeHidden();
		await expect(button(page, /返信する$/)).toHaveCount(0);
	});
});

test.describe("修正依頼", () => {
	test("すべての項目で該当する画面を開け、回答で完了するか、運営の確認が必要かを、回答の前に示す", async ({ page }) => {
		const { care, go } = await openShop(page);
		care.reports = (["opening_hours", "name", "closed", "menu", "course"] as const).map((field, n) =>
			reportOf(n, { field, proposedValue: field === "name" ? null : `見本の内容 ${n}` }),
		);
		await go("/voices?tab=reports");
		for (const [name, to, note] of [
			[
				"営業時間を変更する",
				"page/hours",
				"営業時間を変更してから回答してください。回答すると、この依頼は完了します。",
			],
			[
				"店舗名を確認する",
				"page",
				"店舗名は、運営の確認の後に変更されます。「修正した」と回答すると、変更の申請を運営に送信します。",
			],
			["営業状況を確認する", "page", "「閉店している」と回答すると、運営の確認の後に反映されます。"],
			["メニューを変更する", "menus", "メニューを変更してから回答してください。回答すると、この依頼は完了します。"],
			["コースを変更する", "courses", "コースを変更してから回答してください。回答すると、この依頼は完了します。"],
		]) {
			await expect(page.getByRole("link", { name, exact: true })).toHaveAttribute("href", `/app/${STORE_ID}/${to}`);
			await expect(page.getByText(note!)).toBeVisible();
		}
		await expectTidy(page);
		await expectAccessible(page);
	});

	test("正しい店舗名が書かれていない報告では、店舗名を入力して申請する。回答済みの一覧に申請の状況を示す", async ({
		page,
	}) => {
		const { care, go } = await openShop(page);
		const report = reportOf(1, { field: "name", proposedValue: null, currentValue: "見本酒場" });
		care.reports = [report];
		await go("/voices?tab=reports");
		await button(page, "修正したと回答する").click();
		const dialog = page.getByRole("dialog", { name: "正しい店舗名を入力" });
		const send = button(dialog, "申請して回答する");
		await send.click();
		await expect(dialog.getByText("店舗名を入力してください")).toBeVisible();
		await dialog.getByRole("textbox").fill("見本酒場");
		await expect(dialog.getByText(/現在の掲載内容と同じです/)).toBeVisible();
		await dialog.getByRole("textbox").fill(" 見本酒場 本店 ");
		await send.click();
		await expect(toast(page, "回答しました。運営の確認の後に反映されます")).toBeVisible();
		expect(care.received).toEqual([
			{
				method: "POST",
				path: `/voices/reports/${report.id}/answer`,
				body: { answer: "accepted", name: "見本酒場 本店" },
			},
		]);
		const answered = section(page, "回答済み");
		await expect(answered.getByText("申請した店舗名")).toBeVisible();
		await expect(answered.getByText("見本酒場 本店", { exact: true })).toBeVisible();
		await expect(answered.getByText("運営が確認しています。確認の後に反映されます。")).toBeVisible();
		await expect(answered.getByRole("link", { name: "申請状況を確認する" })).toHaveAttribute(
			"href",
			`/app/${STORE_ID}/page`,
		);
	});

	test("「現在の情報が正しい」の回答の前に、再び届いた場合の扱いを示す。再び届いた依頼には、運営の確認を示す", async ({
		page,
	}) => {
		const { care, go } = await openShop(page);
		const day = 86_400_000;
		const report = reportOf(1);
		care.reports = [
			report,
			reportOf(2, { field: "menu", answer: "disputed", status: "rejected", answeredMs: report.createdMs - 10 * day }),
		];
		await go("/voices?tab=reports");
		const again = page.getByText(/同じ項目の連絡が再び届いたため、運営も確認しています/);
		await expect(button(page, "現在の情報が正しいと回答する")).toBeVisible();
		await expect(again).toBeHidden();
		care.reports = [report, { ...care.reports[1]!, field: "opening_hours" }];
		await page.reload();
		await expect(again).toBeVisible();
		await button(page, "現在の情報が正しいと回答する").click();
		await expect(page.getByText(/90日以内に同じ項目の連絡が再び届いた場合は、運営も確認します/)).toBeVisible();
		await button(page, "回答する").click();
		await expect(page.getByText("修正依頼はありません")).toBeVisible();
		expect(care.received[0]?.body).toEqual({ answer: "disputed" });
	});

	test("店舗の回答の前に運営が完了した依頼も、一覧に残す", async ({ page }) => {
		const { care, go } = await openShop(page);
		care.reports = [reportOf(1, { status: "actioned" }), reportOf(2, { field: "menu", status: "rejected" })];
		await go("/voices?tab=reports");
		const area = section(page, "運営が完了した依頼");
		await expect(area.getByRole("listitem")).toHaveCount(2);
		await expect(area.getByText("運営が確認し、対応を完了しました。")).toBeVisible();
		await expect(area.getByText("運営が確認し、変更しないと判断しました。")).toBeVisible();
		await expect(area.getByRole("button")).toHaveCount(0);
	});
});

test("店舗ページの非公開と再公開の前に、表示が変わる内容を示す", async ({ page }) => {
	const { root } = await openSetup(page);
	const care = await openCare(page);
	await page.goto(`${root}/page`);
	await button(page, "一時的に非公開にする").click();
	await expect(
		page.getByText(/店舗が追加した SNS の投稿も、お客様が保存しているものを含めて.*ネット予約の受付は停止しません/),
	).toBeVisible();
	await button(page.getByRole("dialog").or(page.getByRole("alertdialog")), "一時的に非公開にする").click();
	await expect.poll(() => care.page.isPublished).toBe(false);
	await button(page, "公開する").click();
	const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
	for (const text of [
		"公開中の料理と、その写真・動画",
		/^店舗が追加した SNS の投稿/,
		"お客様の口コミ・コメントへの返信",
		/ネット予約の受付の状態は変わりません/,
	])
		await expect(dialog.getByText(text)).toBeVisible();
	await button(dialog, "戻る").click();
	expect(care.page.isPublished).toBe(false);
	await button(page, "公開する").click();
	await button(dialog, "公開する").click();
	await expect.poll(() => care.page.isPublished).toBe(true);
	expect(care.received.map(({ body }) => body)).toEqual([{ isPublished: false }, { isPublished: true }]);
});

test("コースの一覧と編集画面に、先に表示する料理を示す。変更中は、保存した内容での判定であることを示す", async ({
	page,
}) => {
	const store = await openStore(page, {});
	const list = shopData("many", "/courses") as { courses: StoreCourse[] };
	const [first, second] = list.courses;
	const courses = [first!, { ...second!, name: "おまかせコース", dishNames: [] }];
	await page.route(`**/stores/${STORE_ID}/courses`, (route) =>
		route.fulfill({ json: { success: true, data: { ...list, courses } } }),
	);
	await page.goto(`${store.root}/courses`);
	await expect(page.getByText("先に表示する料理: 刺身、焼き鳥")).toBeVisible();
	await expect(page.getByText("先に表示する料理: なし（説明に料理名を書くと、先に表示します）")).toBeVisible();
	await button(page, new RegExp(first!.name)).first().click();
	const sheet = page.getByRole("dialog");
	const area = sheet.getByRole("region", { name: "このコースを先に表示する料理" });
	await expect(area.getByRole("listitem")).toHaveText(["刺身", "焼き鳥"]);
	await expect(area.getByRole("status")).toBeHidden();
	await sheet.getByRole("textbox", { name: /^説明/ }).fill("天ぷらの盛り合わせまで。");
	await expect(area.getByRole("status")).toContainText("変更した内容は、保存した後に判定します");
	await expectTidy(page);
	await expectAccessible(page);
});

test.describe("操作の一部だけを許可された担当者", () => {
	const without = (...denied: BusinessPermission[]) => BUSINESS_PERMISSIONS.filter((item) => !denied.includes(item));

	test("料理の変更と返信を許可されていない場合は、行えない操作と、読み込めない項目を表示しない", async ({ page }) => {
		const { root } = await openSetup(page, { permissions: without("menu:write", "post:reply") });
		const care = await openCare(page);
		care.voices = [reviewOf(1)];
		care.comments = { [reviewOf(1).id]: [commentOf(1)] };
		care.reports = [reportOf(1), reportOf(2, { field: "menu" }), reportOf(3, { field: "course" })];
		await page.goto(`${root}/page/basic`);
		// SNS アカウントは店舗情報の一部であり、料理の変更を許可されていない担当者も変更できる
		await expect(page.getByRole("heading", { name: "SNS アカウント" })).toBeVisible();
		await expect(button(page, "アカウントを追加する")).toBeVisible();
		await page.goto(`${root}/voices`);
		await button(page, "お客様のコメント 1件").click();
		const sheet = page.getByRole("dialog", { name: "お客様のコメントと返信" });
		await expect(sheet.getByText(commentOf(1).body)).toBeVisible();
		await expect(page.getByRole("button", { name: /^(返信|運営に通報)する$/ })).toHaveCount(0);
		await page.goto(`${root}/voices?tab=reports`);
		await expect(page.getByRole("link", { name: "営業時間を変更する" })).toBeVisible();
		await expect(page.getByRole("link", { name: /^(メニュー|コース)を変更する$/ })).toHaveCount(0);
		await expect(button(page, "修正したと回答する")).toHaveCount(3);
	});

	test("店舗ページの公開の状態を確認できない場合は、表示中と書かない", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const { care, go } = await openShop(page, { permissions: without("store_profile:write") });
		care.videos = [videoOf(1, { menuItemIds: [DISH.first] })];
		await page.route(`**/stores/${STORE_ID}/page`, (route) =>
			route.fulfill({ status: 403, json: { success: false, data: null, code: "FORBIDDEN", errorCode: "FORBIDDEN" } }),
		);
		await go("/videos");
		await expect(section(page, "追加した投稿").getByText("1件")).toBeVisible();
		await expect(page.getByText("お客様に表示中の投稿")).toHaveCount(0);
	});
});
