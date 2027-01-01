import type { Locator, Page } from "@playwright/test";
import { expectAccessible, expectTidy } from "../support/checks";
import { categoryOf, openDishes, type FakeDishes } from "../support/dishes";
import { tablePdf, VIDEO_121S, VIDEO_2S, workbookFile } from "../support/dishFiles";
import { openStore, type FakeStore } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";

/** #2246 料理の登録・一覧の一括の操作・まとめて登録・投稿の関連付け、#2378 昼と夜の価格と売り切れ */
type Shop = { store: FakeStore; dishes: FakeDishes; go: (path: string) => Promise<unknown> };
async function openShop(page: Page, count: number, options: Parameters<typeof openStore>[1] = {}): Promise<Shop> {
	const store = await openStore(page, options);
	const dishes = await openDishes(page, count);
	return { store, dishes, go: (path) => page.goto(store.root + path) };
}
/** 必須の表示も名前に含まれるため、前方一致で指定する */
const nameField = (page: Page): Locator => page.getByRole("textbox", { name: /^料理名(?!・)/ });
/** 絞り込んだ料理をすべて選択する。幅の狭い画面では、選択を始めると «すべて選択» が表示される */
async function selectShown(page: Page): Promise<void> {
	await page
		.getByRole("button", { name: /を編集する$/ })
		.first()
		.waitFor();
	const start = page.getByRole("button", { name: "選択する", exact: true });
	if (await start.isVisible()) await start.click();
	await page
		.getByRole("checkbox", { name: /^表示中の \d+品をすべて選択する$/ })
		.filter({ visible: true })
		.click({ force: true });
}
/** 読み取り元の選択では、貼り付けの欄が最初から表示されている */
async function paste(page: Page, text: string): Promise<void> {
	await page.getByLabel("貼り付ける内容").fill(text);
	await page.getByRole("button", { name: "内容を読み取る" }).click();
}
/** 通知の «売り切れ» には、折り返しを禁止する文字（U+2060）が入っている */
const soldOut = (text: string) => text.replace("売り切れ", "売り\u2060切れ");
const toast = (page: Page, text: string | RegExp) => page.getByText(text).filter({ visible: true }).first();
const photo = { name: "dish.jpg", mimeType: "image/jpeg", buffer: Buffer.from("photo") };
const videoFile = (buffer: Buffer) => ({ name: "dish.mp4", mimeType: "video/mp4", buffer });
/** 種類を確定するまでの操作。候補は料理名から表示され、店舗が決定する */
const decideCategory = (page: Page, name: string) =>
	page.getByRole("button", { name: `「${name}」に決定する` }).click();

test.describe("料理の登録", () => {
	test("写真・料理名・種類・価格だけで登録し、続けて次の料理を登録できる", async ({ page }) => {
		const { dishes, go } = await openShop(page, 0);
		await go("/menus");
		await page.getByRole("button", { name: "料理を登録する" }).filter({ visible: true }).first().click();
		await expect(page).toHaveURL(/\/menus\/new/);
		await page.locator("input[type=file]").first().setInputFiles(photo);
		await nameField(page).fill("鶏の唐揚げ");
		await decideCategory(page, "唐揚げ");
		await page.getByLabel("価格", { exact: true }).fill("680");
		await page.getByRole("button", { name: "登録して次の料理へ進む" }).click();
		await expect(toast(page, "鶏の唐揚げを登録しました")).toBeVisible();
		await expect(nameField(page)).toHaveValue("");
		expect(dishes.catalog.items).toHaveLength(1);
		expect(dishes.item("鶏の唐揚げ")).toMatchObject({
			priceAmount: 680,
			isPublished: true,
			dishCategory: categoryOf("唐揚げ"),
			media: [{ kind: "photo" }],
		});
	});

	test("種類を決定していない料理は、公開では登録できない。非公開では登録できる", async ({ page }) => {
		const { dishes, go } = await openShop(page, 0);
		await go("/menus/new");
		await nameField(page).fill("季節の前菜");
		await page.getByRole("button", { name: "登録する", exact: true }).click();
		await expect(page.getByText("料理の種類を決定してください。決定していない料理は公開できません")).toBeVisible();
		expect(dishes.received).toHaveLength(0);
		await page.getByRole("switch", { name: "お客様に公開する" }).click();
		await page.getByRole("button", { name: "登録する", exact: true }).click();
		await expect(toast(page, "季節の前菜を非公開で登録しました")).toBeVisible();
		await expect(page).toHaveURL(/\/menus(\?|$)/);
	});

	test("写真を登録する料理は、非公開でも種類を決定するまで登録しない", async ({ page }) => {
		const { dishes, go } = await openShop(page, 0);
		await go("/menus/new");
		await page.locator("input[type=file]").first().setInputFiles(photo);
		await nameField(page).fill("季節の前菜");
		await page.getByRole("switch", { name: "お客様に公開する" }).click();
		await page.getByRole("button", { name: "登録する", exact: true }).click();
		await expect(page.getByText(/^料理の種類を決定してください。写真・動画は/)).toBeVisible();
		expect(dishes.received.filter(({ path }) => path === "/menu-items")).toHaveLength(0);
	});

	test("保存に失敗しても入力した内容は残り、再度登録できる", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const { dishes, go } = await openShop(page, 1);
		await go("/menus/new");
		await nameField(page).fill("つくね");
		await decideCategory(page, "つくね");
		dishes.failOnce(/^POST \/menu-items$/, "cut");
		await page.getByRole("button", { name: "登録する", exact: true }).click();
		await expect(page.getByRole("status").or(page.getByRole("alert")).filter({ visible: true }).first()).toBeVisible();
		await expect(nameField(page)).toHaveValue("つくね");
		await page.getByRole("button", { name: "登録する", exact: true }).click();
		await expect(toast(page, "つくねを登録しました")).toBeVisible();
		expect(dishes.catalog.items).toHaveLength(2);
	});

	test("ほかの担当者が先に変更した項目は、どちらを残すか選択する", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const { dishes, go } = await openShop(page, 1);
		const { id } = dishes.item("刺身の盛り合わせ");
		await go(`/menus/${id}`);
		await page.getByLabel("価格", { exact: true }).fill("1580");
		dishes.editByOthers(id, { priceAmount: 1380, description: "産地が日によって変わります" });
		await page.getByRole("button", { name: "保存する" }).click();
		await expect(page.getByText("ほかの担当者が先に変更しました")).toBeVisible();
		await page.getByRole("button", { name: "自分の変更で保存する" }).click();
		await expect(toast(page, "刺身の盛り合わせを保存しました")).toBeVisible();
		expect(dishes.item("刺身の盛り合わせ")).toMatchObject({
			priceAmount: 1580,
			description: "産地が日によって変わります",
		});
	});

	test("動画は選択した時点で送信し、変換の完了まではお客様に表示しないことを案内する", async ({ page }) => {
		const { dishes, go } = await openShop(page, 0);
		await go("/menus/new");
		await page.locator("input[type=file]").first().setInputFiles(videoFile(VIDEO_2S));
		await expect(page.getByText("送信済み").first()).toBeVisible();
		await expect(page.getByText(/保存後に変換します/).first()).toBeVisible();
		await nameField(page).fill("つくね");
		await decideCategory(page, "つくね");
		await page.getByRole("button", { name: "登録する", exact: true }).click();
		await expect(toast(page, "つくねを登録しました")).toBeVisible();
		expect(dishes.item("つくね").media).toMatchObject([{ kind: "video", video: { status: "processing" } }]);
		await expect(page.getByText("動画を変換中").filter({ visible: true }).first()).toBeVisible();
	});

	test("長さと形式の上限を超える動画は、送信する前に理由を表示する", async ({ page }) => {
		const { dishes, go } = await openShop(page, 0);
		await go("/menus/new");
		const input = page.locator("input[type=file]").first();
		await input.setInputFiles(videoFile(VIDEO_121S));
		await expect(page.getByText(/長さが 120 秒を超えています/).first()).toBeVisible();
		expect(dishes.received).toHaveLength(0);
		await page.getByRole("button", { name: "1点目の操作" }).click();
		await page.getByRole("menuitem", { name: "動画を外す" }).click();
		await input.setInputFiles({ name: "dish.webm", mimeType: "video/webm", buffer: VIDEO_2S });
		await expect(page.getByText(/この形式の動画は登録できません/).first()).toBeVisible();
		expect(dishes.received).toHaveLength(0);
	});

	test("動画の送信に失敗した場合は、再送信できる", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const { go } = await openShop(page, 0);
		let isBroken = true;
		await page.route("**/fake-upload/**", (route) => (isBroken ? route.abort("connectionreset") : route.fallback()));
		guard.allow(/ERR_CONNECTION_RESET/);
		await go("/menus/new");
		await page.locator("input[type=file]").first().setInputFiles(videoFile(VIDEO_2S));
		const resend = page.getByRole("button", { name: "再送信する" });
		await expect(resend).toBeVisible();
		isBroken = false;
		await resend.click();
		await expect(page.getByText("送信済み").first()).toBeVisible();
	});

	test("お客様への表示に、入力した内容がすぐに反映される", async ({ page }, { project }) => {
		const { go } = await openShop(page, 1);
		await go("/menus/new");
		await nameField(page).fill("厚切りポテト");
		if (project.name === "phone") await page.getByRole("tab", { name: "お客様への表示" }).click();
		await expect(page.getByLabel("お客様への表示").getByText("厚切りポテト").first()).toBeVisible();
	});
});

/** #2378 昼と夜で価格・売り切れが異なる料理を 1 件で扱う */
test.describe("料理の編集", () => {
	const KARAAGE = "鶏の唐揚げ";
	/** 鶏の唐揚げ（昼と夜の両方に提供、680 円）を開く。前の画面で変更した内容を set で渡す */
	async function openKaraage(page: Page, set: Parameters<FakeDishes["editByOthers"]>[1] = {}): Promise<Shop> {
		const shop = await openShop(page, 12);
		shop.dishes.editByOthers(shop.dishes.item(KARAAGE).id, set);
		await shop.go(`/menus/${shop.dishes.item(KARAAGE).id}`);
		await expect(nameField(page)).toHaveValue(KARAAGE);
		return shop;
	}
	const options = (page: Page, label: string) => page.getByRole("radiogroup", { name: label, exact: true });
	const serve = (page: Page, name: string) =>
		options(page, "提供する時間帯").getByRole("radio", { name, exact: true }).click();
	const markSoldOut = (page: Page, name: string) =>
		options(page, "売り切れにする").getByRole("radio", { name, exact: true }).click();
	const showPreview = async (page: Page, project: string) => {
		if (project === "phone") await page.getByRole("tab", { name: "お客様への表示" }).click();
	};
	const preview = (page: Page) => page.getByRole("region", { name: "お客様への表示" });
	/** 保存の操作の左に表示する、変更の有無 */
	const saveState = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
	const sent = ({ received }: FakeDishes, method: string) => received.filter((one) => one.method === method);
	const save = (page: Page) => page.getByRole("button", { name: "保存する" }).click();
	const lunchPrice = (page: Page) => page.getByLabel("昼の価格", { exact: true });

	test("昼の価格を 1 件の料理に追加し、お客様への表示で両方の価格を確認できる", async ({ page }, { project }) => {
		const { dishes, go } = await openKaraage(page);
		await expect(lunchPrice(page)).toHaveCount(0);
		await page.getByRole("button", { name: "昼の価格を追加する" }).click();
		// 空欄の間は、使用される夜の価格を示す
		await expect(lunchPrice(page)).toBeFocused();
		await expect(lunchPrice(page)).toHaveAttribute("placeholder", "680");
		await lunchPrice(page).fill("580");
		await showPreview(page, project.name);
		await expect(preview(page).getByText("昼 580円").first()).toBeVisible();
		await expect(preview(page).getByText("夜 680円").first()).toBeVisible();
		await save(page);
		await expect(toast(page, "鶏の唐揚げを保存しました")).toBeVisible();
		expect(dishes.item(KARAAGE)).toMatchObject({ priceAmount: 680, lunchPriceAmount: 580 });
		expect(dishes.catalog.items.filter(({ name }) => name === KARAAGE)).toHaveLength(1);
		await go(`/menus/${dishes.item(KARAAGE).id}`);
		await expect(lunchPrice(page)).toHaveValue("580");
		await page.getByRole("button", { name: "昼の価格を削除する" }).click();
		await expect(lunchPrice(page)).toHaveCount(0);
		await save(page);
		await expect.poll(() => dishes.item(KARAAGE).lunchPriceAmount).toBeNull();
	});

	test("昼だけの料理に変更しても、表示している価格を保存する。別に登録した夜の価格は残る", async ({ page }) => {
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		await serve(page, "昼だけ");
		await expect(page.getByLabel("価格", { exact: true })).toHaveValue("580");
		await page.getByLabel("価格", { exact: true }).fill("600");
		await save(page);
		await expect(toast(page, "鶏の唐揚げを保存しました")).toBeVisible();
		expect(dishes.item(KARAAGE)).toMatchObject({
			servingSlots: ["lunch"],
			priceAmount: 680,
			lunchPriceAmount: 600,
		});
	});

	test("終日と、昼と夜は、別の設定として保存する", async ({ page }) => {
		const { dishes, go } = await openKaraage(page);
		await expect(options(page, "提供する時間帯").getByRole("radio", { name: "昼と夜", exact: true })).toBeChecked();
		await expect(page.getByText(/間の時間帯を除く/)).toBeVisible();
		await serve(page, "終日");
		await save(page);
		await expect(toast(page, "鶏の唐揚げを保存しました")).toBeVisible();
		expect(dishes.item(KARAAGE).servingSlots).toEqual([]);
		await go(`/menus/${dishes.item(KARAAGE).id}`);
		await expect(options(page, "提供する時間帯").getByRole("radio", { name: "終日", exact: true })).toBeChecked();
	});

	test("昼だけを売り切れにし、直後に元に戻せる。夜だけへの変更も 1 回の操作で行える", async ({ page }, { project }) => {
		const { dishes } = await openKaraage(page);
		const stock = () => [dishes.item(KARAAGE).stock, ...dishes.item(KARAAGE).soldOutSlots];
		await expect(page.getByText("昼・夜とも販売中")).toBeVisible();
		await markSoldOut(page, "昼だけ");
		await expect(toast(page, soldOut("鶏の唐揚げを、昼だけ売り切れにしました"))).toBeVisible();
		await expect(page.getByText("昼は売り切れ・夜は販売中")).toBeVisible();
		await expect(page.getByText("明日 12/25（金）の営業から、自動で販売中に戻ります。")).toBeVisible();
		await expect.poll(stock).toEqual(["available", "lunch"]);
		await page.getByRole("button", { name: "元に戻す" }).click();
		await expect.poll(stock).toEqual(["available"]);
		await expect(page.getByText("昼・夜とも販売中")).toBeVisible();
		await markSoldOut(page, "昼だけ");
		await expect.poll(stock).toEqual(["available", "lunch"]);
		await markSoldOut(page, "夜だけ");
		await expect.poll(stock).toEqual(["available", "dinner"]);
		await showPreview(page, project.name);
		await expect(preview(page).getByText("夜は売り切れ")).toHaveCount(2);
		if (project.name === "phone") await page.getByRole("tab", { name: "入力内容" }).click();
		await page.getByRole("button", { name: "販売中に戻す" }).click();
		await expect.poll(stock).toEqual(["available"]);
		// 販売状況は保存の対象ではない
		await expect(saveState(page, "変更はありません")).toBeVisible();
		expect(sent(dishes, "PATCH")).toHaveLength(0);
	});

	test("昼だけから夜だけへの変更が途中で失敗した場合は、保存されている状態を表示する", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const { dishes } = await openKaraage(page, { soldOutSlots: ["lunch"] });
		dishes.failOnce(/^POST \/menu-items\/stock$/, "cut", { body: { state: "available" } });
		await markSoldOut(page, "夜だけ");
		// 夜の売り切れは保存され、昼の解除だけが失敗している
		await expect.poll(() => dishes.item(KARAAGE).stock).toBe("today");
		await expect(page.getByText("本日は売り切れ")).toBeVisible();
		await expect(options(page, "売り切れにする").getByRole("radio", { name: "本日", exact: true })).toBeChecked();
	});

	test("夜だけに提供する料理では、昼の価格と、昼だけ・夜だけの売り切れを選択できない", async ({ page }) => {
		await openKaraage(page, { servingSlots: ["dinner"] });
		const soldOut = options(page, "売り切れにする");
		await expect(soldOut.getByRole("radio", { name: "本日", exact: true })).toBeVisible();
		await expect(soldOut.getByRole("radio", { name: /だけ$/ })).toHaveCount(0);
		await expect(page.getByRole("button", { name: "昼の価格を追加する" })).toHaveCount(0);
		// 昼にも提供する変更を保存すると、選択できることを示す
		await serve(page, "昼と夜");
		await expect(soldOut.getByRole("radio", { name: /だけ$/ })).toHaveCount(0);
		await expect(page.getByText(/変更を保存すると、昼だけ・夜だけの売り切れを選択できます/)).toBeVisible();
	});

	test("夜だけの料理を昼にも提供する場合は、残っている昼の価格を選択するまで、表示も保存もしない", async ({ page }, {
		project,
	}) => {
		const { dishes } = await openKaraage(page, { servingSlots: ["dinner"], lunchPriceAmount: 500 });
		await serve(page, "昼と夜");
		const question = page.getByRole("group", { name: "昼の価格を選択してください" });
		await expect(question.getByText(/現在、お客様には夜の価格（680円）だけを表示しています/)).toBeVisible();
		await expect(lunchPrice(page)).toHaveCount(0);
		await showPreview(page, project.name);
		await expect(preview(page).getByText("昼の価格を選択するまで", { exact: false })).toBeVisible();
		await expect(preview(page).getByText("昼 500円")).toHaveCount(0);
		await save(page);
		await expect(question.getByRole("alert")).toHaveText("昼の価格を選択すると、保存できます。");
		expect(sent(dishes, "PATCH")).toHaveLength(0);
		await expect(question.getByRole("button", { name: "昼 500円・夜 680円にする" })).toBeVisible();
		await question.getByRole("button", { name: "昼も夜も 680円にする" }).click();
		await save(page);
		await expect(toast(page, "鶏の唐揚げを保存しました")).toBeVisible();
		expect(dishes.item(KARAAGE)).toMatchObject({
			servingSlots: ["dinner", "lunch"],
			priceAmount: 680,
			lunchPriceAmount: null,
		});
	});

	test("昼の価格が 0円の場合は、確認してから保存する", async ({ page }) => {
		const { dishes } = await openKaraage(page);
		await page.getByRole("button", { name: "昼の価格を追加する" }).click();
		await lunchPrice(page).fill("0");
		await save(page);
		await expect(page.getByText(/昼の価格が 0円です/)).toBeVisible();
		expect(sent(dishes, "PATCH")).toHaveLength(0);
		await page.getByRole("button", { name: "昼 0円・夜 680円にする" }).click();
		await save(page);
		await expect(toast(page, "鶏の唐揚げを保存しました")).toBeVisible();
		expect(dishes.item(KARAAGE).lunchPriceAmount).toBe(0);
	});

	test("夜の価格が空欄の場合は、昼の価格だけでは登録できない理由を表示する", async ({ page }) => {
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		const dinner = page.getByLabel("夜の価格", { exact: true });
		await dinner.fill("");
		await save(page);
		await expect(page.getByText(/夜の価格を入力してください.*昼と夜を別の料理として登録してください/)).toBeVisible();
		await expect(dinner).toBeFocused();
		expect(sent(dishes, "PATCH")).toHaveLength(0);
	});

	test("時価の料理に昼の価格だけを入力した場合も、入力を無視せずに理由を表示する", async ({ page }) => {
		const { dishes } = await openKaraage(page, { priceAmount: null, priceNote: "時価" });
		await page.getByRole("button", { name: "昼の価格を追加する" }).click();
		await lunchPrice(page).fill("580");
		await save(page);
		await expect(page.getByText(/夜の価格を時価にする場合は、昼と夜を別の料理として登録してください/)).toBeVisible();
		await expect(lunchPrice(page)).toHaveValue("580");
		expect(sent(dishes, "PATCH")).toHaveLength(0);
	});

	test("自分が時間帯を、ほかの担当者が価格を変更した場合は、両方を並べて選択する", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const { dishes } = await openKaraage(page);
		await serve(page, "昼だけ");
		dishes.editByOthers(dishes.item(KARAAGE).id, { lunchPriceAmount: 500 });
		await save(page);
		const notice = page.getByRole("alert").filter({ hasText: "ほかの担当者が先に変更しました" });
		await expect(notice.getByText("現在の内容: 昼 500円・夜 680円")).toBeVisible();
		await expect(notice.getByText("自分の変更: 昼だけ")).toBeVisible();
		await page.getByRole("button", { name: "自分の変更で保存する" }).click();
		await expect(toast(page, "鶏の唐揚げを保存しました")).toBeVisible();
		// 画面に表示していた 680 円を、昼の価格として保存する
		expect(dishes.item(KARAAGE)).toMatchObject({
			servingSlots: ["lunch"],
			priceAmount: 680,
			lunchPriceAmount: null,
		});
	});

	test("料理の種類を変更すると、移るものと残るものを保存の前に示し、残った投稿の件数を保存の後に示す", async ({
		page,
	}) => {
		const { dishes } = await openKaraage(page);
		await expect(page.getByText("お客様が選択", { exact: true })).toBeVisible();
		const change = page.getByRole("button", { name: "変更する", exact: true });
		await change.click();
		await expect(
			page.getByText("店舗の写真・動画（3点）と、店舗が追加した投稿は、新しい種類の料理として表示されます。"),
		).toBeVisible();
		const left = page.getByText("お客様の投稿とレビューは「唐揚げ」に残り、この料理には表示されなくなります。");
		await expect(left).toBeVisible();
		// 新しい種類を選択するまでは、変更として扱わない
		await expect(saveState(page, "変更はありません")).toBeVisible();
		await page.getByRole("button", { name: "「唐揚げ」のままにする" }).click();
		await expect(left).toHaveCount(0);
		await change.click();
		await page.getByPlaceholder(/種類を検索/).fill("焼き鳥");
		await page.getByRole("option", { name: "焼き鳥" }).click();
		await expect(page.getByText("保存すると、「唐揚げ」から「焼き鳥」に変わります")).toBeVisible();
		await expect(
			page.getByText(/「食べたい」に保存しているお客様の一覧でも、料理が「焼き鳥」に変わります/),
		).toBeVisible();
		await expect(page.getByText(/^見出しは「.+」のままです/)).toBeVisible();
		await save(page);
		await expect(toast(page, "鶏の唐揚げを保存しました。投稿 1件は「唐揚げ」に残っています")).toBeVisible();
		expect(dishes.item(KARAAGE).dishCategory).toEqual(categoryOf("焼き鳥"));
		await page.getByRole("button", { name: "元に戻す" }).click();
		await expect.poll(() => dishes.item(KARAAGE).dishCategory).toEqual(categoryOf("唐揚げ"));
	});

	test("残った投稿の件数を確認できない場合は、確認できなかったことを示す", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		guard.allow(/ERR_CONNECTION_RESET/);
		const shop = await openShop(page, 12);
		await page.route("**/menu-items/*/posts**", (route) => route.abort("connectionreset"));
		await shop.go(`/menus/${shop.dishes.item(KARAAGE).id}`);
		await page.getByRole("button", { name: "変更する", exact: true }).click();
		await page.getByPlaceholder(/種類を検索/).fill("焼き鳥");
		await page.getByRole("option", { name: "焼き鳥" }).click();
		await save(page);
		await expect(toast(page, /変更前の種類に残った投稿の件数は確認できませんでした/)).toBeVisible({ timeout: 15_000 });
	});

	test("画面の描画が遅い端末でも、種類の候補の一覧が入力の途中で閉じない", async ({ page }) => {
		await page.addInitScript(() => {
			const nextFrame = window.requestAnimationFrame.bind(window);
			window.requestAnimationFrame = (run) => window.setTimeout(() => nextFrame(run), 400);
		});
		await openKaraage(page);
		await page.getByRole("button", { name: "変更する", exact: true }).click();
		await page.getByPlaceholder(/種類を検索/).fill("焼き鳥");
		const option = page.getByRole("option", { name: "焼き鳥" });
		await expect(option).toBeVisible();
		// 遅れて実行される処理が終わるまで待ち、一覧が残ることを確認する
		await page.waitForTimeout(800);
		await expect(option).toBeVisible();
	});

	test("保存の操作を常に表示し、変更の有無を示す。キーボードで移動した欄が、その下に隠れない", async ({ page }) => {
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		const button = page.getByRole("button", { name: "保存する" });
		await expect(saveState(page, "変更はありません")).toBeVisible();
		await expect(button).toBeDisabled();
		await button.click({ force: true });
		expect(sent(dishes, "PATCH")).toHaveLength(0);
		const bar = await button.boundingBox();
		const dinnerOnly = options(page, "提供する時間帯").getByRole("radio", { name: "夜だけ", exact: true });
		for (const [target, key] of [
			[lunchPrice(page), "5"],
			[dinnerOnly, "Space"],
		] as const) {
			// 保存の操作の下に隠れる位置から、焦点を移す
			await target.evaluate((node) => {
				node.closest("main")!.scrollBy(0, node.getBoundingClientRect().bottom - innerHeight);
				(node as HTMLElement).focus();
			});
			await target.press(key);
			await expect(saveState(page, "保存していない変更があります")).toBeVisible();
			const isShown = await target.evaluate((node) => {
				const { x, y, width, height } = node.getBoundingClientRect();
				return node.contains(document.elementFromPoint(x + width / 2, y + height - 2));
			});
			expect(isShown).toBe(true);
			// 変更しても、保存の操作の位置は変わらない
			expect(await button.boundingBox()).toEqual(bar);
			await page.getByRole("button", { name: "変更を取り消す" }).click();
			await expect(saveState(page, "変更はありません")).toBeVisible();
		}
	});

	test("複製と削除の操作に、投稿の扱いと元に戻す方法を示す", async ({ page }) => {
		await openKaraage(page);
		await page.getByRole("button", { name: "その他の操作" }).click();
		await expect(
			page.getByRole("menuitem", { name: /複製する.*お客様がこの料理を選択した投稿は引き継ぎません/ }),
		).toBeVisible();
		await expect(
			page.getByRole("menuitem", { name: /削除する.*30 日以内は、料理の一覧から復元できます/ }),
		).toBeVisible();
	});

	test("昼の価格と昼だけの売り切れがある料理でも、配置が崩れず、読み上げに対応する", async ({ page }) => {
		await openKaraage(page, { lunchPriceAmount: 580, soldOutSlots: ["lunch"] });
		await expect(page.getByText("昼は売り切れ・夜は販売中")).toBeVisible();
		await expectTidy(page);
		await expectAccessible(page);
	});
});

test.describe("料理の一覧", () => {
	test("売り切れにし、直後に取り消せる", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		await go("/menus");
		await page.getByRole("button", { name: "鶏の唐揚げを本日売り切れにする" }).click();
		await expect(toast(page, soldOut("鶏の唐揚げを本日売り切れにしました"))).toBeVisible();
		await expect.poll(() => dishes.item("鶏の唐揚げ").stock).toBe("today");
		await page.getByRole("button", { name: "元に戻す" }).click();
		await expect.poll(() => dishes.item("鶏の唐揚げ").stock).toBe("available");
	});

	test("絞り込んだ料理を選択し、まとめて非公開にして、直後に取り消せる", async ({ page }) => {
		const { dishes, go } = await openShop(page, 40);
		const isPublished = () => dishes.catalog.items.filter((item) => item.isPublished).length;
		const before = isPublished();
		await go("/menus?filter=lunch");
		const lunch = dishes.catalog.items.filter(({ servingSlots }) => servingSlots.includes("lunch")).length;
		await selectShown(page);
		await expect(page.getByText(`${lunch}品を選択中`)).toBeVisible();
		await page.getByRole("button", { name: "非公開にする", exact: true }).click();
		await expect(toast(page, `${lunch}品を非公開にしました`)).toBeVisible();
		expect(isPublished()).toBe(before - lunch);
		await page.getByRole("button", { name: "元に戻す" }).click();
		await expect.poll(isPublished).toBe(before);
	});

	test("種類が未確定の料理は公開の対象から除き、残りを公開する", async ({ page }) => {
		const { dishes, go } = await openShop(page, 40);
		await go("/menus?filter=unpublished");
		await selectShown(page);
		await page.getByRole("button", { name: "公開する", exact: true }).click();
		const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
		await expect(dialog.getByText(/料理の種類が未確定の 1品は公開できません/)).toBeVisible();
		await dialog.getByRole("button", { name: "公開する" }).click();
		await expect(toast(page, /品を公開しました/)).toBeVisible();
		const hidden = dishes.catalog.items.filter((item) => !item.isPublished);
		expect(hidden.every(({ dishCategory }) => dishCategory === null)).toBe(true);
	});

	test("検索・条件・並び順は URL に残り、料理を編集して戻っても維持する", async ({ page }) => {
		const { go } = await openShop(page, 40);
		await go("/menus");
		await page.getByRole("searchbox").or(page.getByLabel("料理名・種類で検索")).first().fill("唐揚げ");
		await expect(page.getByText("4品を表示")).toBeVisible();
		await page.getByRole("button", { name: "鶏の唐揚げを編集する" }).click();
		await expect(nameField(page)).toHaveValue("鶏の唐揚げ");
		await page.goBack();
		await expect(page.getByText("4品を表示")).toBeVisible();
	});

	test("登録の状況に、公開の条件までの残りの数を表示する。料金の画面へは案内しない", async ({ page }, { project }) => {
		const { go } = await openShop(page, 4);
		await go("/menus");
		await expect(page.getByText("公開の条件まであと 6品")).toBeVisible();
		// 動画は写真の枚数に含めない
		await expect(page.getByText("公開の条件まであと 1枚")).toBeVisible();
		const note = page.getByText(/^店舗ページとネット予約の公開には、/);
		await expect(note).toBeVisible({ visible: project.name !== "phone" });
		await expect(page.getByText("割引の条件")).toHaveCount(0);
		await expect(page.getByRole("main").getByRole("link", { name: /条件/ })).toHaveCount(0);
	});

	test("共用の端末では、売り切れの切り替えだけを操作できる", async ({ page }) => {
		const { go } = await openShop(page, 12, { isSharedDevice: true });
		await go("/menus");
		await expect(page.getByRole("button", { name: "鶏の唐揚げを本日売り切れにする" })).toBeVisible();
		await expect(page.getByRole("button", { name: "料理を登録する" })).toHaveCount(0);
		await expect(page.getByRole("button", { name: /を編集する$/ })).toHaveCount(0);
		await expect(page.getByRole("button", { name: "選択する", exact: true })).toHaveCount(0);
	});

	test("料理を変更する権限が無い場合は、内容と売り切れの切り替えだけを表示する", async ({ page }) => {
		const { go } = await openShop(page, 12, { permissions: ["menu:sold_out", "reservation:read"] });
		await go("/menus");
		await expect(page.getByText("鶏の唐揚げ").filter({ visible: true }).first()).toBeVisible();
		await expect(page.getByRole("button", { name: /を編集する$|^料理を登録する$|^まとめて登録する$/ })).toHaveCount(0);
		await expectTidy(page);
		await expectAccessible(page);
	});
});

test.describe("お客様の投稿の関連付け", () => {
	test("候補を確認して関連付け、直後に取り消せる。お客様が選択した投稿は取り消せない", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		await go(`/menus/${dishes.item("鶏の唐揚げ").id}`);
		await expect(page.getByText("お客様が選択", { exact: true })).toBeVisible();
		await page.getByRole("button", { name: "1件目の候補の投稿を関連付ける" }).click();
		await expect(toast(page, "投稿を関連付けました")).toBeVisible();
		await expect(page.getByRole("button", { name: "2件目の投稿の関連付けを取り消す" })).toBeVisible();
		await page.getByRole("button", { name: "元に戻す" }).click();
		await expect(page.getByRole("button", { name: /の関連付けを取り消す$/ })).toHaveCount(0);
		// 投稿そのものを隠す操作は設けない
		await expect(page.getByRole("button", { name: /投稿を(非表示|削除|隠)/ })).toHaveCount(0);
	});
});

test.describe("まとめて登録する", () => {
	const register = (page: Page, count: number) =>
		page
			.getByRole("button", { name: `${count}品を登録する` })
			.filter({ visible: true })
			.first();

	test("写真を読み取り、確認が必要な料理を修正してから登録する", async ({ page }) => {
		const { dishes, go } = await openShop(page, 0);
		await go("/menus/import");
		await page.locator("input[type=file]").first().setInputFiles(photo);
		await expect(page.getByText("確認が必要な料理").first()).toBeVisible();
		await expectTidy(page);
		await expectAccessible(page);
		await expect(page.getByText(/品残っています/).first()).toBeVisible();
		await page.getByLabel("つくねの価格").fill("220");
		const confirm = page.getByRole("button", { name: "この内容で確定する" }).filter({ visible: true });
		while ((await confirm.count()) > 0) await confirm.first().click();
		await expect(page.getByText("すべて確認済みです")).toBeVisible();
		await page.getByRole("button", { name: /^候補をすべて確定する/ }).click();
		await register(page, 6).click();
		await expect(page).toHaveURL(/\/menus\?filter=uncategorized/);
		expect(dishes.catalog.sections.map(({ name }) => name)).toEqual(["焼き物", "揚げ物"]);
		expect(dishes.catalog.items.map(({ name, priceAmount, isPublished }) => [name, priceAmount, isPublished])).toEqual([
			["ねぎま", 190, false],
			["つくね", 220, false],
			["せせり", 210, false],
			["砂肝", 190, false],
			["鶏の唐揚げ", 680, false],
			["揚げ出し豆腐", null, false],
		]);
		expect(dishes.item("鶏の唐揚げ").dishCategory).toEqual(categoryOf("唐揚げ"));
	});

	test("文章を貼り付けて登録する", async ({ page }) => {
		const { dishes, go } = await openShop(page, 0);
		await go("/menus/import");
		await paste(page, "【一品料理】\nポテトサラダ 460\nだし巻き卵 580円");
		await register(page, 2).click();
		await expect(page).toHaveURL(/\/menus/);
		await expect.poll(() => dishes.catalog.items.map(({ name }) => name)).toEqual(["ポテトサラダ", "だし巻き卵"]);
	});

	test("表計算のファイル（.xlsx）は、列の対応を確認してから追加する", async ({ page }) => {
		const { dishes, go } = await openShop(page, 0);
		await go("/menus/import");
		await page
			.locator("input[type=file]")
			.first()
			.setInputFiles({
				name: "メニュー.xlsx",
				mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
				buffer: workbookFile([
					["見出し", "料理名", "価格（税込）"],
					["揚げ物", "鶏の唐揚げ", 680],
					["揚げ物", "揚げ出し豆腐", 520],
				]),
			});
		// 列の対応を確認する画面が開いてから検査する。開く前に始めると、背後の画面を検査し、開く途中の色で失敗する
		await expect(page.getByRole("dialog")).toBeVisible();
		await expectTidy(page);
		await expectAccessible(page);
		await page.getByRole("button", { name: "2品を確認の表に追加する" }).click();
		await register(page, 2).click();
		await expect.poll(() => dishes.catalog.items.map(({ priceAmount }) => priceAmount)).toEqual([680, 520]);
	});

	test("PDF はページごとに画像へ変換してから読み取る", async ({ page }) => {
		const { dishes, go } = await openShop(page, 0);
		await go("/menus/import");
		await page
			.locator("input[type=file]")
			.first()
			.setInputFiles({ name: "menu.pdf", mimeType: "application/pdf", buffer: tablePdf(2) });
		await expect(page.getByText("menu.pdf 2ページ").first()).toBeVisible({ timeout: 30_000 });
		await expect
			.poll(() => dishes.received.filter(({ path }) => path === "/menu-readings").length, { timeout: 30_000 })
			.toBe(2);
	});

	test("読み取れないファイルは理由を表示し、ほかの方法を選択できる", async ({ page }) => {
		const { go } = await openShop(page, 0);
		await go("/menus/import");
		await page
			.locator("input[type=file]")
			.first()
			.setInputFiles({ name: "メニュー.docx", mimeType: "application/msword", buffer: Buffer.from("x") });
		await expect(page.getByText(/対応していない形式です/)).toBeVisible();
		await expect(page.getByRole("button", { name: "写真・ファイルを選択する" })).toBeVisible();
	});

	test("登録に失敗しても確認した内容は残り、再度登録できる", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const { dishes, go } = await openShop(page, 0);
		await go("/menus/import");
		await paste(page, "ポテトサラダ 460");
		dishes.failOnce(/^POST \/menu-items$/, { status: 500, code: "INTERNAL" });
		await register(page, 1).click();
		await expect(register(page, 1)).toBeEnabled();
		expect(dishes.catalog.items).toHaveLength(0);
		await register(page, 1).click();
		await expect.poll(() => dishes.catalog.items.length).toBe(1);
	});
});
