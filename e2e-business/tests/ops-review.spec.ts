import type { Page } from "@playwright/test";
import { expectAccessible, expectTidy } from "../support/checks";
import { openOps, resolved, stopOf } from "../support/ops";
import { expect, NETWORK_NOISE, test } from "../support/test";

/** #2380 運営の審査。停止の解除・コメントの削除・対応した担当者・対応する理由を見る */
const CONTENTS = "/ops/contents";
/** 見出しと本文から、1 件のカードを選ぶ */
const card = (page: Page, text: string | RegExp) =>
	page.getByRole("main").locator("article, li").filter({ hasText: text }).first();
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const inspect = async (page: Page) => {
	await expectTidy(page);
	await expectAccessible(page);
};
const TAKEN = "ほかの担当者の対応、または店舗の操作が先に完了したため、保存していません。";

for (const theme of ["light", "dark"] as const)
	test(`確認する内容の 4 つと、対応済みの一覧 / ${theme}`, async ({ page }) => {
		await openOps(page, { theme });
		for (const [view, text] of [
			["reports", "コメントは、この画面から削除できます。"],
			["reports&status=done", "対応した担当者"],
			["storeReports", "店舗の回答が、7日以内にありませんでした。"],
			["storeReports&status=done", "対応した担当者"],
			["published", "掲載を停止する"],
			["stopped", "停止した担当者: 山田 太郎"],
		] as const) {
			await page.goto(`${CONTENTS}?view=${view}`);
			await expect(page.getByText(text).first()).toBeVisible();
			await inspect(page);
		}
		for (const path of ["/ops/reviews", "/ops"]) {
			await page.goto(path);
			await page.getByText("対応済み", { exact: true }).first().click();
			await expect(page.getByText("対応した担当者").first()).toBeVisible();
			await inspect(page);
		}
	});

test("停止中の内容: 停止した理由・日・担当者を示し、投稿を確認してから解除する", async ({ page }) => {
	const ops = await openOps(page);
	await page.goto(CONTENTS);
	await page.getByText("停止中の内容", { exact: true }).click();
	await expect(page).toHaveURL(/view=stopped/);
	// 要対応・対応済みの区別が無い一覧である
	await expect(page.getByText("要対応", { exact: true })).toHaveCount(0);
	const rows = page.getByRole("main").getByRole("listitem");
	await expect(rows).toHaveCount(4);
	await expect(rows.first()).toContainText("SNS の投稿・12月23日（水） 停止");
	await expect(rows.first()).toContainText("停止した理由: 権利者から申し出があったため");
	await expect(rows.first().getByRole("link", { name: "投稿を開く" })).toHaveAttribute(
		"href",
		"https://www.tiktok.com/@mihon/video/3",
	);
	// 記録が無い項目は出さない
	await expect(rows.last()).not.toContainText(/停止した理由|停止した担当者|記録/);

	await rows.first().getByRole("button", { name: "停止を解除する" }).click();
	const dialog = page.getByRole("alertdialog", { name: "停止を解除しますか？" });
	await expect(dialog).toContainText("三軒茶屋駅前本店」の投稿は、再びお客様に表示されます。");
	await expect(dialog).toContainText("料理との関連付けは、解約の間に停止した投稿を除いて戻りません。");
	await expect(dialog).toContainText("店舗のオーナーに通知します。");
	await inspect(page);
	await dialog.getByRole("button", { name: "戻る" }).click();
	expect(ops.sent).toEqual([]);

	await rows.first().getByRole("button", { name: "停止を解除する" }).click();
	await dialog.getByRole("button", { name: "停止を解除する" }).click();
	await expect(page.getByText("停止を解除しました")).toBeVisible();
	await expect(rows).toHaveCount(3);
	expect(ops.sent).toEqual([{ method: "DELETE", path: `content-stops/${stopOf(1).id}`, body: null }]);
});

test("停止中の内容: 写真・動画は、解除しても自動では表示に戻らないことを示す", async ({ page }) => {
	await openOps(page);
	await page.goto(`${CONTENTS}?view=stopped`);
	await button(page, "停止を解除する").nth(1).click();
	const dialog = page.getByRole("alertdialog");
	await expect(dialog).toContainText("の写真・動画は、自動では表示に戻りません。店舗が料理に登録し直すと");
	await expect(dialog).not.toContainText("再びお客様に表示されます");
});

test("停止中の内容: 続きを表示できる。1 件も無い場合は、そのことを示す", async ({ page }) => {
	const ops = await openOps(page);
	ops.nextStops = [stopOf(9, { storeName: "次のページの店舗" })];
	await page.goto(`${CONTENTS}?view=stopped`);
	await expect(page.getByText("次のページの店舗")).toHaveCount(0);
	await button(page, "続きを表示する").click();
	await expect(page.getByText("次のページの店舗")).toBeVisible();
	await expect(button(page, "続きを表示する")).toHaveCount(0);
	ops.empty();
	await page.reload();
	await expect(page.getByText("停止中の内容はありません")).toBeVisible();
	await inspect(page);
});

test("コメントの通報だけに、削除の操作を出す。理由を入力するまで削除できない", async ({ page }) => {
	const ops = await openOps(page);
	await page.goto(CONTENTS);
	const target = card(page, "料理と関係のない宣伝です");
	await expect(target).toBeVisible();
	for (const text of ["評価 5点中 2点", "著作権などの権利侵害", "予約の電話がつながりません"])
		await expect(card(page, text).getByRole("button", { name: "コメントを削除する" })).toHaveCount(0);
	await target.getByRole("textbox", { name: "運営用メモ" }).fill("宣伝のため");
	await target.getByRole("button", { name: "コメントを削除する" }).click();
	const dialog = page.getByRole("dialog", { name: "コメントを削除しますか？" });
	await expect(dialog).toContainText("料理と関係のない宣伝です");
	await expect(dialog).toContainText("削除を取り消すことはできません。");
	await expect(dialog).toContainText("店舗と利用者には表示されません");
	const reason = dialog.getByRole("textbox", { name: "削除する理由" });
	// 入力済みのメモは、利用者のコメントでは理由として使う
	await expect(reason).toHaveValue("宣伝のため");
	await reason.fill(" ");
	await expect(dialog.getByText("理由を入力してください")).toBeVisible();
	await inspect(page);
	await reason.fill("宣伝を目的とした書き込みのため");
	await dialog.getByRole("button", { name: "コメントを削除する" }).click();
	await expect(page.getByText("コメントを削除しました")).toBeVisible();
	await expect(target).toHaveCount(0);
	expect(ops.sent.at(-1)?.body).toEqual({ decision: "remove", note: "宣伝を目的とした書き込みのため" });
});

test("店舗の返信を削除する場合は、理由が店舗に通知されることを示し、運営用メモを引き継がない", async ({ page }) => {
	const ops = await openOps(page);
	await page.goto(CONTENTS);
	const target = card(page, "ご指摘の内容は事実と異なります");
	await expect(target).toContainText("店舗の返信・");
	await target.getByRole("textbox", { name: "運営用メモ" }).fill("社内の確認の記録");
	await target.getByRole("button", { name: "コメントを削除する" }).click();
	const dialog = page.getByRole("dialog", { name: "コメントを削除しますか？" });
	await expect(dialog).toContainText("店舗のオーナーへの通知に表示されます");
	const reason = dialog.getByRole("textbox", { name: "店舗に通知する理由" });
	await expect(reason).toHaveValue("");
	await reason.fill("事実の確認ができない内容のため");
	await dialog.getByRole("button", { name: "コメントを削除する" }).click();
	await expect(page.getByText("コメントを削除しました")).toBeVisible();
	expect(ops.sent.at(-1)?.body).toEqual({ decision: "remove", note: "事実の確認ができない内容のため" });
});

test("削除済みのコメントへの別の通報は、対応済みにするだけである", async ({ page }) => {
	const ops = await openOps(page);
	await page.goto(CONTENTS);
	const target = card(page, "予約の電話がつながりません");
	await expect(target.getByRole("button")).toHaveText(["対応済みにする"]);
	await target.getByRole("button", { name: "対応済みにする" }).click();
	await expect(target).toHaveCount(0);
	expect(ops.sent.at(-1)?.body).toEqual({ decision: "remove", note: "対応の前に削除済み" });
});

test("対応した担当者と日時を示す。記録が無い過去の行では、項目を出さない", async ({ page }) => {
	await openOps(page);
	await page.goto(`${CONTENTS}?view=reports&status=done`);
	await expect(card(page, "料理と関係のない宣伝です")).toContainText(
		`対応した担当者${resolved.resolvedByName}対応した日時12/23（水）18:00`,
	);
	await expect(card(page, "投稿・")).toContainText("掲載を継続");
	await expect(card(page, "投稿・")).not.toContainText(/対応した|記録/);
	await page.goto(`${CONTENTS}?view=storeReports&status=done`);
	// 店舗の回答だけで完了した報告
	await expect(card(page, "誤りではない")).toContainText("対応なし");
	await expect(card(page, "誤りではない")).not.toContainText("対応した");
	await page.goto("/ops");
	await page.getByText("対応済み", { exact: true }).first().click();
	// 担当者の氏名が登録されていない場合は、日時だけを示す
	await expect(card(page, "書類の文字の判読不可")).toContainText("対応した日時12/22（火）18:00");
	await expect(card(page, "書類の文字の判読不可")).not.toContainText("対応した担当者");
});

test("誤り報告: 対応する理由を示し、申請が残る報告では、承認の操作を「店舗の申請」だけに置く", async ({ page }) => {
	const ops = await openOps(page);
	await page.goto(`${CONTENTS}?view=storeReports`);
	for (const text of [
		"店舗の回答が、7日以内にありませんでした。",
		"店舗が、閉店していることを認めました。未処理の申請がないため、この画面で完了にしてください。",
		"店舗が「誤りではない」と回答してから90日以内に、同じ項目の報告が届きました。",
		"店舗が閉店しているため、店舗は回答できません。",
		"担当の店舗がないため、運営が対応します。",
	])
		await expect(page.getByText(text)).toBeVisible();
	await expect(card(page, "営業時間の誤り")).toContainText("同じ利用者による再度の報告（前回の結果: 対応なし）");
	await expect(card(page, "コースの誤り")).toContainText("閉店として表示中");

	const named = card(page, "店舗名の誤り");
	await expect(named).toContainText("店舗の回答報告のとおり誤りがある店舗が入力した店名炭火焼鳥と土鍋ごはん 灯り");
	await expect(named.getByRole("button")).toHaveCount(0);
	await expect(named.getByRole("textbox")).toHaveCount(0);
	await named.getByRole("link", { name: "店舗の申請を開く" }).click();
	await expect(page).toHaveURL(/\/ops\/reviews$/);
	await expect(button(page, "承認する").first()).toBeVisible();

	// 店舗が解約している場合
	ops.storeReports.pending = ops.storeReports.pending
		.filter(({ reason }) => reason === "store_closed")
		.map((one) => ({ ...one, isShownClosed: false }));
	await page.goto(`${CONTENTS}?view=storeReports`);
	await expect(page.getByText("店舗が解約しているため、店舗は回答できません。")).toBeVisible();
	await expect(page.getByText("閉店として表示中")).toHaveCount(0);
});

test("取り下げの申請を、対応済みの一覧に理由とともに示す。理由が分からない場合は項目を出さない", async ({ page }) => {
	await openOps(page);
	await page.goto("/ops/reviews");
	await page.getByText("対応済み", { exact: true }).first().click();
	await expect(page.getByText("取り下げ", { exact: true })).toHaveCount(3);
	await expect(card(page, "店舗が申請を取り消したため")).toContainText("取り下げた日時12/23（水）18:00");
	await expect(card(page, "店舗の登録者が別の会社に変わったため")).toBeVisible();
	const unknown = card(page, "移転しました");
	await expect(unknown).toContainText("取り下げた日時");
	await expect(unknown).not.toContainText("取り下げの理由");
});

test("ほかの担当者が先に対応していた場合は、閉じるまで残る通知で示し、一覧を読み直す", async ({ page, guard }) => {
	guard.allow(NETWORK_NOISE);
	const ops = await openOps(page);
	const notice = page.getByTestId("toast").filter({ hasText: TAKEN });
	const close = async () => {
		await expect(notice).toBeVisible();
		await notice.getByRole("button").click();
		await expect(notice).toHaveCount(0);
	};
	for (const one of [
		...ops.reports.pending,
		...ops.storeReports.pending,
		...ops.requests.pending,
		...ops.verifications.pending,
		...ops.disputes.pending,
		...ops.contents,
		...ops.stops,
	])
		ops.taken.add(one.id);

	await page.goto(CONTENTS);
	await card(page, "料理と関係のない宣伝です").getByRole("button", { name: "掲載を継続する" }).click();
	await close();
	await expect(card(page, "料理と関係のない宣伝です")).toHaveCount(0);
	await button(page, "コメントを削除する").first().click();
	await page.getByRole("dialog").getByRole("textbox").fill("理由");
	await page.getByRole("dialog").getByRole("button", { name: "コメントを削除する" }).click();
	await close();
	await expect(page.getByRole("dialog")).toHaveCount(0);

	await page.goto(`${CONTENTS}?view=storeReports`);
	await button(page, "対応済みにする").first().click();
	await close();

	await page.goto(`${CONTENTS}?view=published`);
	await button(page, "掲載を停止する").first().click();
	await page.getByRole("dialog").getByRole("textbox").fill("理由");
	await page.getByRole("dialog").getByRole("button", { name: "掲載を停止する" }).click();
	await close();
	await expect(page.getByRole("dialog")).toHaveCount(0);

	await page.goto(`${CONTENTS}?view=stopped`);
	await button(page, "停止を解除する").first().click();
	await page.getByRole("alertdialog").getByRole("button", { name: "停止を解除する" }).click();
	await close();
	await expect(page.getByRole("main").getByRole("listitem")).toHaveCount(3);

	await page.goto("/ops/reviews");
	await button(page, "差し戻す").first().click();
	await page.getByRole("combobox", { name: "差し戻しの理由" }).first().selectOption({ label: "店名の不一致" });
	await button(page, "差し戻す").first().click();
	await close();
	expect(ops.sent.map(({ path }) => path.split("/")[0])).toEqual([
		"content-reports",
		"content-reports",
		"store-reports",
		"contents",
		"content-stops",
		"change-requests",
	]);
});
