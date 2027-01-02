import type { Locator, Page } from "@playwright/test";
import type { UpdateItemsInput } from "@shared/contracts/menus";
import type { MenuItem } from "@shared/domain/menu";
import { expectAccessible, expectTidy } from "../support/checks";
import { companyAnswers } from "../support/company";
import { addedPost, categoryOf, openDishes, type FakeDishes } from "../support/dishes";
import { tablePdf, VIDEO_121S, VIDEO_2S, workbookFile } from "../support/dishFiles";
import { ORG_ID } from "../support/org";
import { openStore, STORE_ID, type FakeStore } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";

/** #2246 料理の登録・一覧の一括の操作・まとめて登録・投稿の関連付け、#2378 ランチとディナーの価格と売り切れ */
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
		await expect(
			toast(page, "つくねを登録できませんでした。入力した内容は残っています。しばらくしてから、再度お試しください。"),
		).toBeVisible();
		await expect(nameField(page)).toHaveValue("つくね");
		await page.getByRole("button", { name: "登録する", exact: true }).click();
		await expect(toast(page, "つくねを登録しました")).toBeVisible();
		expect(dishes.catalog.items).toHaveLength(2);
	});

	test("登録した後に削除された料理を送信し直した場合は、そのことを示し、新しい料理として登録できる (#2397)", async ({
		page,
	}) => {
		const { dishes, go } = await openShop(page, 1);
		await go("/menus/new");
		await nameField(page).fill("つくね");
		await decideCategory(page, "つくね");
		const sent: string[] = [];
		await page.route(
			({ pathname }) => pathname.endsWith("/menu-items"),
			async (route) => {
				if (route.request().method() !== "POST") return route.fallback();
				const [{ id }] = route.request().postDataJSON().items;
				sent.push(id);
				if (sent.length > 1) return route.fallback();
				await route.fulfill({ status: 201, json: { success: true, data: { items: [], registeredIds: [id] } } });
			},
		);
		await page.getByRole("button", { name: "登録する", exact: true }).click();
		await expect(toast(page, /^つくねは登録の後に削除されたため、今回の入力を保存していません/)).toBeVisible();
		await expect(nameField(page)).toHaveValue("つくね");
		await page.getByRole("button", { name: "登録する", exact: true }).click();
		await expect(toast(page, "つくねを登録しました")).toBeVisible();
		expect(sent[1]).not.toBe(sent[0]);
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
		await page.getByRole("button", { name: "自分の内容で保存する" }).click();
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

/** #2378 ランチとディナーで価格・売り切れが異なる料理を 1 件で扱う */
test.describe("料理の編集", () => {
	const KARAAGE = "鶏の唐揚げ";
	/** 鶏の唐揚げ（ランチとディナーの両方に提供、680 円）を開く。前の画面で変更した内容を set で渡す */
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
	/** 販売状況の操作は、どの状態でも 1 つのボタンから、変更した後の状態を選択する */
	const stockButton = (page: Page) => page.getByRole("button", { name: "販売状況を変更する", exact: true });
	const openStock = (page: Page) => stockButton(page).click();
	const stockChoice = (page: Page, name: string) => page.getByRole("menuitemradio", { name: new RegExp(`^${name}`) });
	const changeStock = async (page: Page, name: string) => {
		await openStock(page);
		await stockChoice(page, name).click();
	};
	const boxOf = async (target: Locator) => (await target.boundingBox())!;
	/** 公開と販売の状態の 1 行 */
	const stockState = (page: Page, text: string | RegExp) => page.getByRole("status").filter({ hasText: text });
	const showPreview = async (page: Page, project: string) => {
		if (project === "phone") await page.getByRole("tab", { name: "お客様への表示" }).click();
	};
	const showForm = async (page: Page, project: string) => {
		if (project === "phone") await page.getByRole("tab", { name: "入力内容" }).click();
	};
	const preview = (page: Page) => page.getByRole("region", { name: "お客様への表示" });
	/** 保存の操作と、保存していない項目の名前を示す帯 */
	const unsaved = (page: Page, text: string) => page.getByRole("status").getByText(text, { exact: true });
	const saveButton = (page: Page) => page.getByRole("button", { name: "保存する", exact: true });
	const save = (page: Page) => saveButton(page).click();
	const sent = ({ received }: FakeDishes, method: string) => received.filter((one) => one.method === method);
	const lunchPrice = (page: Page) => page.getByLabel("ランチの価格", { exact: true });
	/** サイズ・追加の 1 行目の、加算・減算の選択と金額 */
	const optionSign = (page: Page) => page.getByRole("combobox", { name: "加算・減算 1", exact: true });
	const optionAmount = (page: Page) => page.getByLabel("金額 1", { exact: true });
	const reduced: MenuItem["options"][number] = { kind: "size", name: "小", priceDelta: -100, servingSlot: null };
	const pickCategory = async (page: Page, name: string) => {
		await page.getByRole("button", { name: "変更する", exact: true }).click();
		await page.getByPlaceholder(/種類を検索/).fill(name);
		await page.getByRole("option", { name }).click();
	};

	test("ランチの価格を 1 件の料理に追加し、お客様への表示で両方の価格を確認できる", async ({ page }, { project }) => {
		const { dishes, go } = await openKaraage(page);
		await expect(lunchPrice(page)).toHaveCount(0);
		await page.getByRole("button", { name: "ランチの価格を追加する" }).click();
		// 追加した直後は空欄とし、ほかの価格を欄の中に示さない
		await expect(lunchPrice(page)).toBeFocused();
		await expect(lunchPrice(page)).toHaveValue("");
		await expect(lunchPrice(page)).not.toHaveAttribute("placeholder");
		await lunchPrice(page).fill("580");
		await showPreview(page, project.name);
		await expect(preview(page).getByText("ランチ 580円").first()).toBeVisible();
		await expect(preview(page).getByText("ディナー 680円").first()).toBeVisible();
		await save(page);
		await expect(toast(page, "鶏の唐揚げを保存しました（ランチ 580円・ディナー 680円）")).toBeVisible();
		expect(dishes.item(KARAAGE)).toMatchObject({ priceAmount: 680, lunchPriceAmount: 580 });
		expect(dishes.catalog.items.filter(({ name }) => name === KARAAGE)).toHaveLength(1);
		await go(`/menus/${dishes.item(KARAAGE).id}`);
		await expect(lunchPrice(page)).toHaveValue("580");
		await page.getByRole("button", { name: "ランチの価格を削除する" }).click();
		await expect(lunchPrice(page)).toHaveCount(0);
		await expect(page.getByText("保存すると、ランチの価格（580円）が削除されます")).toBeVisible();
		await expect(unsaved(page, "保存していない変更: ランチの価格")).toBeVisible();
		await save(page);
		await expect.poll(() => dishes.item(KARAAGE).lunchPriceAmount).toBeNull();
	});

	test("ランチのみの料理に変更しても、表示している価格を保存する。別に登録したディナーの価格は残る", async ({
		page,
	}) => {
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		// お客様には時間帯の名前を付けて表示を続けるため、「表示されなくなる」とは示さない
		const effect = page.getByText("保存すると、お客様に「ランチのみ」と表示されます", { exact: true });
		const kept = page.getByText("ディナーには提供しません。ディナーの価格（680円）の登録は残ります。");
		await expect(effect).toHaveCount(0);
		await serve(page, "ランチのみ");
		await expect(effect).toBeVisible();
		await expect(kept).toBeVisible();
		await expect(page.getByLabel("価格", { exact: true })).toHaveValue("580");
		await page.getByLabel("価格", { exact: true }).fill("600");
		await save(page);
		await expect(toast(page, "鶏の唐揚げを保存しました（600円）")).toBeVisible();
		expect(dishes.item(KARAAGE)).toMatchObject({
			servingSlots: ["lunch"],
			priceAmount: 680,
			lunchPriceAmount: 600,
		});
	});

	test("ランチのみの料理の価格を空欄にする場合は、残していたディナーの価格も削除されることを、保存の前に示す", async ({
		page,
	}) => {
		const { dishes } = await openKaraage(page, { servingSlots: ["lunch"], lunchPriceAmount: 580 });
		await page.getByLabel("価格", { exact: true }).fill("");
		await expect(
			page.getByText("保存すると、ランチの価格（580円）とディナーの価格（680円）が削除されます"),
		).toBeVisible();
		await expect(page.getByText(/登録は残ります/)).toHaveCount(0);
		await save(page);
		await expect.poll(() => dishes.item(KARAAGE).priceAmount).toBeNull();
		expect(dishes.item(KARAAGE).lunchPriceAmount).toBeNull();
	});

	test("新しく登録する料理では、時間帯を変更する前に入力したランチの価格を送信しない", async ({ page }) => {
		const { dishes, go } = await openShop(page, 1);
		await go("/menus/new");
		await nameField(page).fill("つくね");
		await decideCategory(page, "つくね");
		await page.getByLabel("価格", { exact: true }).fill("220");
		await page.getByRole("button", { name: "ランチの価格を追加する" }).click();
		await lunchPrice(page).fill("180");
		await serve(page, "ディナーのみ");
		await page.getByRole("button", { name: "登録する", exact: true }).click();
		await expect(toast(page, "つくねを登録しました")).toBeVisible();
		expect(dishes.item("つくね")).toMatchObject({
			servingSlots: ["dinner"],
			priceAmount: 220,
			lunchPriceAmount: null,
		});
	});

	test("終日と、ランチとディナーは、別の設定として保存する", async ({ page }) => {
		const { dishes, go } = await openKaraage(page);
		const chosen = (name: string) => options(page, "提供する時間帯").getByRole("radio", { name, exact: true });
		await expect(chosen("ランチとディナー")).toBeChecked();
		await expect(page.getByText("ランチとディナーの間は提供しません。")).toBeVisible();
		await serve(page, "終日");
		await expect(page.getByText("ランチとディナーの間も提供します。")).toBeVisible();
		// どちらの時間帯でも提供を続けるため、お客様への表示が変わるものは無い
		await expect(page.getByText(/^保存すると/)).toHaveCount(0);
		await save(page);
		await expect(toast(page, "鶏の唐揚げを保存しました（680円）")).toBeVisible();
		expect(dishes.item(KARAAGE).servingSlots).toEqual([]);
		await go(`/menus/${dishes.item(KARAAGE).id}`);
		await expect(chosen("終日")).toBeChecked();
	});

	test("ランチだけを売り切れにし、直後に元に戻せる。ディナーだけへの変更も 1 回の操作で行える", async ({ page }, {
		project,
	}) => {
		const { dishes } = await openKaraage(page);
		const stock = () => [dishes.item(KARAAGE).stock, ...dishes.item(KARAAGE).soldOutSlots];
		await expect(stockState(page, "公開中・販売中")).toBeVisible();
		await openStock(page);
		await expect(page.getByText("選択すると、すぐにお客様への表示に反映されます（保存は不要です）")).toBeVisible();
		// 選択する前に、選択した後の結果と、現在の状態を確認できる
		await expect(page.getByRole("menuitemradio")).toHaveText([
			"販売中",
			"本日は売り切れ明日 12/25（金）の朝 5:00 に、ランチもディナーも自動で販売中に戻ります",
			"本日のランチだけ売り切れディナーは販売中です。ランチは明日 12/25（金）の朝 5:00 に戻ります",
			"本日のディナーだけ売り切れランチは販売中です。ディナーは明日 12/25（金）の朝 5:00 に戻ります",
			"再開するまで売り切れ自動では販売中に戻りません",
		]);
		await expect(stockChoice(page, "販売中")).toBeChecked();
		await expect(page.getByRole("menuitemradio", { checked: true })).toHaveCount(1);
		await stockChoice(page, "本日のランチだけ売り切れ").click();
		await expect(toast(page, soldOut("鶏の唐揚げのランチを売り切れにしました"))).toBeVisible();
		const state = stockState(page, soldOut("公開中・ランチは売り切れ、ディナーは販売中"));
		await expect(state.getByText("ランチは明日 12/25（金）の朝 5:00 に販売中に戻ります")).toBeVisible();
		await expect.poll(stock).toEqual(["available", "lunch"]);
		await page.getByRole("button", { name: "元に戻す" }).click();
		await expect.poll(stock).toEqual(["available"]);
		await expect(stockState(page, "公開中・販売中")).toBeVisible();
		await changeStock(page, "本日のランチだけ売り切れ");
		await expect.poll(stock).toEqual(["available", "lunch"]);
		// もう一方が売り切れの場合は、選択すると販売中に戻ることを示し、通知でも、戻した時間帯を示す
		await openStock(page);
		await expect(stockChoice(page, "本日のディナーだけ売り切れ")).toContainText("ランチは販売中に戻ります。");
		await stockChoice(page, "本日のディナーだけ売り切れ").click();
		await expect(toast(page, soldOut("鶏の唐揚げのランチを販売中に戻し、ディナーを売り切れにしました"))).toBeVisible();
		await expect.poll(stock).toEqual(["available", "dinner"]);
		await showPreview(page, project.name);
		await expect(preview(page).getByText("ディナーは売り切れ")).toHaveCount(2);
		await showForm(page, project.name);
		await openStock(page);
		await expect(stockChoice(page, "本日のディナーだけ売り切れ")).toBeChecked();
		await stockChoice(page, "販売中").click();
		await expect.poll(stock).toEqual(["available"]);
		await expect(toast(page, "鶏の唐揚げを販売中に戻しました")).toBeVisible();
		// 販売状況は保存の対象ではない
		await expect(saveButton(page)).toHaveCount(0);
		expect(sent(dishes, "PATCH")).toHaveLength(0);
		// 現在と同じ状態を選択した場合は、送信しない
		const count = sent(dishes, "POST").length;
		await changeStock(page, "販売中");
		await expect(page.getByRole("menuitemradio")).toHaveCount(0);
		expect(sent(dishes, "POST")).toHaveLength(count);
	});

	test("どの販売状況でも、操作・タブ・写真の位置が変わらず、写真 3 枚の全体が最初の画面に入る", async ({ page }) => {
		await openKaraage(page, { lunchPriceAmount: 580 });
		const more = page.getByRole("button", { name: "その他の操作" });
		const photos = page.getByRole("region", { name: "写真・動画" }).getByRole("img").or(page.locator("main li img"));
		await expect(photos.nth(2)).toBeVisible();
		const tab = page.getByRole("tab", { name: "入力内容" });
		// 縦に並べる幅では、タブも同じ位置に置く
		const fixed = [
			stockButton(page),
			more,
			...((await tab.isVisible()) ? [tab] : []),
			...(await photos.all()).slice(0, 3),
		];
		const places = () => Promise.all(fixed.map(boxOf));
		const first = await places();
		const { width, height } = page.viewportSize()!;
		for (const box of first) {
			expect(box.y).toBeGreaterThanOrEqual(0);
			expect(box.y + box.height).toBeLessThanOrEqual(height);
		}
		for (const [choice, state] of [
			["本日は売り切れ", "公開中・本日は売り切れ"],
			["本日のランチだけ売り切れ", "公開中・ランチは売り切れ、ディナーは販売中"],
			["本日のディナーだけ売り切れ", "公開中・ランチは販売中、ディナーは売り切れ"],
			["再開するまで売り切れ", "公開中・再開するまで売り切れ"],
			["販売中", "公開中・販売中"],
		] as const) {
			await changeStock(page, choice);
			const shown = stockState(page, soldOut(state));
			await expect(shown).toBeVisible();
			const now = await places();
			now.forEach((box, index) => {
				expect(box.x).toBeCloseTo(first[index].x, 0);
				expect(box.y).toBeCloseTo(first[index].y, 0);
			});
			expect((await boxOf(shown)).x + 1).toBeLessThan(now[0].x + now[0].width);
			expect(now[1].x + now[1].width).toBeLessThanOrEqual(width);
		}
	});

	test("通知は、右に並ぶお客様への表示に重ならない", async ({ page }, { project }) => {
		test.skip(project.name === "phone", "幅 390 では、お客様への表示を並べない");
		await openKaraage(page);
		await changeStock(page, "再開するまで売り切れ");
		const box = await boxOf(page.getByTestId("toast"));
		const gap = (await boxOf(preview(page))).x - (box.x + box.width);
		expect(gap).toBeGreaterThanOrEqual(0);
		expect(gap).toBeLessThanOrEqual(20);
	});

	test("販売状況の変更に失敗した場合は、できなかった操作と、現在の販売状況を示す", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const { dishes } = await openKaraage(page);
		dishes.failOnce(/^POST \/menu-items\/stock$/, "cut");
		await changeStock(page, "本日は売り切れ");
		await expect(
			toast(
				page,
				new RegExp(`^${soldOut("鶏の唐揚げを売り切れにできませんでした。販売中のままです。")}しばらくしてから`),
			),
		).toBeVisible();
		await expect(stockState(page, "公開中・販売中")).toBeVisible();
		await changeStock(page, "本日は売り切れ");
		await expect(stockState(page, soldOut("公開中・本日は売り切れ"))).toBeVisible();
		dishes.failOnce(/^POST \/menu-items\/stock$/, { status: 500, code: "INTERNAL" });
		await changeStock(page, "販売中");
		await expect(
			toast(page, new RegExp(`^${soldOut("鶏の唐揚げを販売中に戻せませんでした。売り切れのままです。")}`)),
		).toBeVisible();
		await expect(stockState(page, soldOut("公開中・本日は売り切れ"))).toBeVisible();
	});

	test("両方が売り切れの料理を一方だけの売り切れにする操作では、販売中に戻した時間帯と、戻せなかった時間帯を示す", async ({
		page,
		guard,
	}) => {
		guard.allow(NETWORK_NOISE);
		const { dishes } = await openKaraage(page, { stock: "until_back" });
		const still = "ランチもディナーも売り\u2060切れのままです。";
		const closeToast = () => page.getByTestId("toast").getByRole("button", { name: "閉じる" }).click();
		for (const [choice, failed] of [
			["本日のランチだけ売り切れ", "鶏の唐揚げのディナーを販売中に戻せませんでした。"],
			["本日のディナーだけ売り切れ", "鶏の唐揚げのランチを販売中に戻せませんでした。"],
		] as const) {
			dishes.failOnce(/^POST \/menu-items\/stock$/, { status: 500, code: "INTERNAL" });
			await changeStock(page, choice);
			await expect(page.getByTestId("toast")).toContainText(`${failed}${still}`);
			await closeToast();
		}
		// 既に売り切れの料理では、「売り切れにできませんでした」と示さない
		dishes.failOnce(/^POST \/menu-items\/stock$/, { status: 500, code: "INTERNAL" });
		await changeStock(page, "本日は売り切れ");
		await expect(page.getByTestId("toast")).toContainText(
			"鶏の唐揚げの販売状況を変更できませんでした。売り\u2060切れのままです。",
		);
		await closeToast();
		await expect(stockState(page, soldOut("公開中・再開するまで売り切れ"))).toBeVisible();
		await changeStock(page, "本日のランチだけ売り切れ");
		await expect(
			toast(page, soldOut("鶏の唐揚げのディナーを販売中に戻しました。ランチは売り切れのままです。")),
		).toBeVisible();
		await expect(stockState(page, soldOut("公開中・ランチは売り切れ、ディナーは販売中"))).toBeVisible();
	});

	test("一方の時間帯だけの変更に失敗した場合は、対象の時間帯と、売り切れのままの時間帯を示す", async ({
		page,
		guard,
	}) => {
		guard.allow(NETWORK_NOISE);
		const { dishes } = await openKaraage(page, { soldOutSlots: ["lunch"] });
		const still = "ディナーは販売中、ランチは売り\u2060切れのままです。";
		for (const [choice, failed] of [
			["販売中", "鶏の唐揚げを販売中に戻せませんでした。"],
			["本日のディナーだけ売り切れ", "鶏の唐揚げのディナーを売り\u2060切れにできませんでした。"],
		] as const) {
			dishes.failOnce(/^POST \/menu-items\/stock$/, { status: 500, code: "INTERNAL" });
			await changeStock(page, choice);
			await expect(page.getByTestId("toast")).toContainText(`${failed}${still}`);
			await page.getByTestId("toast").getByRole("button", { name: "閉じる" }).click();
		}
		expect(dishes.item(KARAAGE).soldOutSlots).toEqual(["lunch"]);
	});

	test("ランチだけからディナーだけへの変更が途中で失敗した場合は、保存されている状態を表示する", async ({
		page,
		guard,
	}) => {
		guard.allow(NETWORK_NOISE);
		const { dishes } = await openKaraage(page, { soldOutSlots: ["lunch"] });
		dishes.failOnce(/^POST \/menu-items\/stock$/, "cut", { body: { state: "available" } });
		await changeStock(page, "本日のディナーだけ売り切れ");
		// ディナーの売り切れは保存され、ランチの解除だけが失敗している
		await expect.poll(() => dishes.item(KARAAGE).stock).toBe("today");
		await expect(toast(page, /途中までしか変更できませんでした/)).toBeVisible();
		await expect(stockState(page, soldOut("公開中・本日は売り切れ"))).toBeVisible();
	});

	test("ディナーのみの料理では、ランチの価格と、時間帯だけの売り切れを選択できない", async ({ page }) => {
		await openKaraage(page, { servingSlots: ["dinner"] });
		await openStock(page);
		await expect(page.getByRole("menuitemradio")).toHaveText([/^販売中$/, /^本日は売り切れ/, /^再開するまで売り切れ/]);
		await page.keyboard.press("Escape");
		await expect(page.getByRole("button", { name: "ランチの価格を追加する" })).toHaveCount(0);
		// 販売状況は保存済みの内容に対する操作のため、時間帯を変更しても、保存するまで選択肢を増やさない
		await serve(page, "ランチとディナー");
		await openStock(page);
		await expect(page.getByRole("menuitemradio")).toHaveCount(3);
	});

	test("ディナーのみの料理をランチにも提供する場合は、残っているランチの価格を選択するまで、表示も保存もしない", async ({
		page,
	}, { project }) => {
		const { dishes } = await openKaraage(page, { servingSlots: ["dinner"], lunchPriceAmount: 500 });
		await serve(page, "ランチとディナー");
		const question = page.getByRole("group", { name: "ランチの価格を選択してください" });
		await expect(
			question.getByText("以前に登録したランチの価格（500円）が残っています。選択した後も変更できます。"),
		).toBeVisible();
		await expect(question.getByRole("button")).toHaveText([
			"ランチ 500円・ディナー 680円にする",
			"ランチもディナーも 680円にする",
		]);
		await expect(lunchPrice(page)).toHaveCount(0);
		// 選択するまで、見本は保存済みの内容（ディナーのみ）のままとし、その理由を示す
		await showPreview(page, project.name);
		await expect(preview(page).getByText("価格に誤りがあるため、保存済みの価格を表示しています")).toBeVisible();
		await expect(preview(page).getByText("680円").first()).toBeVisible();
		await expect(preview(page).getByText(/500円/)).toHaveCount(0);
		await showForm(page, project.name);
		await save(page);
		await expect(question.getByRole("alert")).toHaveText("ランチの価格を選択していないため、保存できません");
		expect(sent(dishes, "PATCH")).toHaveLength(0);
		await question.getByRole("button", { name: "ランチもディナーも 680円にする" }).click();
		await save(page);
		await expect(toast(page, "鶏の唐揚げを保存しました（680円）")).toBeVisible();
		expect(dishes.item(KARAAGE)).toMatchObject({
			servingSlots: ["dinner", "lunch"],
			priceAmount: 680,
			lunchPriceAmount: null,
		});
	});

	test("ランチの価格が 0円の場合は、確認してから保存する", async ({ page }, { project }) => {
		const { dishes } = await openKaraage(page);
		await page.getByRole("button", { name: "ランチの価格を追加する" }).click();
		await lunchPrice(page).fill("0");
		const question = page.getByRole("group", { name: "ランチの価格が 0円です。表示する価格を選択してください" });
		await expect(question.getByText("お客様には、ランチの価格を 0円と表示します。")).toBeVisible();
		// 確認するまで、見本は保存済みの価格のままとする
		await showPreview(page, project.name);
		await expect(preview(page).getByText("価格に誤りがあるため、保存済みの価格を表示しています")).toBeVisible();
		await expect(preview(page).getByText(/0円と|ランチ 0円/)).toHaveCount(0);
		await showForm(page, project.name);
		await save(page);
		await expect(question.getByRole("alert")).toHaveText("ランチの価格（0円）を確認していないため、保存できません");
		expect(sent(dishes, "PATCH")).toHaveLength(0);
		await page.getByRole("button", { name: "ランチ 0円・ディナー 680円にする" }).click();
		await save(page);
		await expect(toast(page, "鶏の唐揚げを保存しました（ランチ 0円・ディナー 680円）")).toBeVisible();
		expect(dishes.item(KARAAGE).lunchPriceAmount).toBe(0);
	});

	test("価格を 1 つだけ登録したランチのみの料理でも、0円は確認してから保存する", async ({ page }) => {
		const { dishes } = await openKaraage(page, { servingSlots: ["lunch"] });
		await page.getByLabel("価格", { exact: true }).fill("0");
		await save(page);
		const question = page.getByRole("group", { name: "ランチの価格が 0円です。表示する価格を選択してください" });
		await expect(question.getByRole("alert")).toBeVisible();
		expect(sent(dishes, "PATCH")).toHaveLength(0);
		await question.getByRole("button", { name: "ランチ 0円にする" }).click();
		await save(page);
		await expect.poll(() => dishes.item(KARAAGE).priceAmount).toBe(0);
	});

	test("ディナーの価格が空欄の場合は、ランチの価格だけでは登録できない理由を表示する", async ({ page }, {
		project,
	}) => {
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		const dinner = page.getByLabel("ディナーの価格", { exact: true });
		await dinner.fill("");
		await save(page);
		await expect(dinner).toBeFocused();
		await expect(dinner).toHaveAccessibleDescription(
			"ディナーの価格を入力してください ディナーが時価の場合は、この料理を複製し、「ランチのみ」と「ディナーのみ」の 2 件に分けてください",
		);
		expect(sent(dishes, "PATCH")).toHaveLength(0);
		// 見本は、両方とも保存済みの価格のままとし、その理由を示す
		await showForm(page, project.name);
		await lunchPrice(page).fill("600");
		await showPreview(page, project.name);
		await expect(preview(page).getByText("価格に誤りがあるため、保存済みの価格を表示しています")).toBeVisible();
		await expect(preview(page).getByText("ランチ 580円").first()).toBeVisible();
		await expect(preview(page).getByText("ディナー 680円").first()).toBeVisible();
		await expect(preview(page).getByText(/600円|価格未設定/)).toHaveCount(0);
	});

	test("持ち帰りの価格に誤りがある間も、見本の説明と、表示する店内の価格が一致する", async ({ page }, { project }) => {
		await openKaraage(page, { lunchPriceAmount: 580 });
		await lunchPrice(page).fill("600");
		await page.getByText("説明・アレルギー・持ち帰りなど").click();
		await page.getByText("持ち帰り・配達・酒類", { exact: true }).click();
		await page.getByLabel("持ち帰りの価格", { exact: true }).fill("90.5");
		await showPreview(page, project.name);
		await expect(preview(page).getByText("価格に誤りがあるため、保存済みの価格を表示しています")).toBeVisible();
		await expect(preview(page).getByText("ランチ 580円").first()).toBeVisible();
		await expect(preview(page).getByText(/600円/)).toHaveCount(0);
	});

	test("時価の料理にランチの価格だけを入力した場合も、入力を無視せずに理由を表示する", async ({ page }) => {
		const { dishes } = await openKaraage(page, { priceAmount: null, priceNote: "時価" });
		await page.getByRole("button", { name: "ランチの価格を追加する" }).click();
		await lunchPrice(page).fill("580");
		await save(page);
		await expect(page.getByLabel("ディナーの価格", { exact: true })).toHaveAccessibleDescription(
			/^ディナーの価格を入力してください ディナーが時価の場合は、/,
		);
		await expect(lunchPrice(page)).toHaveValue("580");
		expect(sent(dishes, "PATCH")).toHaveLength(0);
	});

	test("新しく登録する料理では、複製ではなく、2 件に分けて登録することを案内する", async ({ page }) => {
		const { go } = await openShop(page, 1);
		await go("/menus/new");
		// 任意の項目の要約には、設定した内容だけを示す
		await expect(page.getByText(/^アレルギー: /).filter({ visible: true })).toHaveText("アレルギー: 未確認");
		await nameField(page).fill("つくね");
		await decideCategory(page, "つくね");
		await page.getByRole("button", { name: "ランチの価格を追加する" }).click();
		await lunchPrice(page).fill("180");
		await page.getByRole("button", { name: "登録する", exact: true }).click();
		await expect(page.getByLabel("ディナーの価格", { exact: true })).toHaveAccessibleDescription(
			"ディナーの価格を入力してください ディナーが時価の場合は、「ランチのみ」と「ディナーのみ」の 2 件に分けて登録してください",
		);
	});

	test("価格に小数を入力しても、桁の多い金額にしない。1 円単位で入力することを示す", async ({ page }) => {
		const { dishes } = await openKaraage(page);
		const price = page.getByLabel("価格", { exact: true });
		const taxed = page.getByRole("radiogroup", { name: "税の区分" });
		const offset = async () => (await boxOf(taxed)).y - (await boxOf(price)).y;
		const before = await offset();
		await price.fill("");
		// 1 文字ずつ入力しても、小数点が取り除かれない
		await price.pressSequentially("12.5");
		await expect(price).toHaveValue("12.5");
		await expect(price).toHaveAccessibleDescription("価格は 1 円単位で入力してください");
		// 欄の下に文が出ても、隣の税の区分の位置は変わらない
		expect(await offset()).toBeCloseTo(before, 0);
		// 修正するまで、欄の文字・赤い枠・理由を残す
		await price.blur();
		await expect(price).toHaveValue("12.5");
		await expect(price).toHaveAttribute("aria-invalid", "true");
		await expect(page.getByText("価格は 1 円単位で入力してください")).toBeVisible();
		await price.fill("1,250");
		await expect(page.getByText("価格は 1 円単位で入力してください")).toHaveCount(0);
		await expect(price).not.toHaveAttribute("aria-invalid", "true");
		await save(page);
		await expect.poll(() => dishes.item(KARAAGE).priceAmount).toBe(1250);
	});

	test("小数を入力したまま何度保存しても、切り捨てた金額を保存も表示もしない", async ({ page }, { project }) => {
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		await lunchPrice(page).fill("58.5");
		await expect(unsaved(page, "保存していない変更: ランチの価格")).toBeVisible();
		for (let times = 0; times < 2; times++) {
			// 見本は、保存済みの価格のままとする
			await showPreview(page, project.name);
			await expect(preview(page).getByText("ランチ 580円").first()).toBeVisible();
			await expect(preview(page).getByText(/58円/)).toHaveCount(0);
			await save(page);
			await expect(lunchPrice(page)).toBeFocused();
			await expect(lunchPrice(page)).toHaveValue("58.5");
			await expect(lunchPrice(page)).toHaveAccessibleDescription("価格は 1 円単位で入力してください");
			// 見本の価格が入力と異なる理由を示す
			await showPreview(page, project.name);
			await expect(preview(page).getByText("価格に誤りがあるため、保存済みの価格を表示しています")).toBeVisible();
			await showForm(page, project.name);
		}
		expect(sent(dishes, "PATCH")).toHaveLength(0);
		await lunchPrice(page).fill("585");
		await save(page);
		await expect(toast(page, "鶏の唐揚げを保存しました（ランチ 585円・ディナー 680円）")).toBeVisible();
	});

	test("小数を入力したままの価格は、変更の取り消しと、欄が無くなる時間帯の変更で消える", async ({ page }) => {
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		await lunchPrice(page).fill("58.5");
		await page.getByRole("button", { name: "変更を取り消す" }).click();
		await expect(lunchPrice(page)).toHaveValue("580");
		await expect(saveButton(page)).toHaveCount(0);
		await lunchPrice(page).fill("58.5");
		await serve(page, "ディナーのみ");
		await save(page);
		await expect.poll(() => dishes.item(KARAAGE).servingSlots).toEqual(["dinner"]);
		expect(dishes.item(KARAAGE)).toMatchObject({ priceAmount: 680, lunchPriceAmount: 580 });
	});

	for (const [text, reason] of [
		["12345678", "9,999,999円以下で入力してください"],
		["-580", "0 以上の数字だけで入力してください"],
		["12、5", "0 以上の数字だけで入力してください"],
	] as const)
		test(`登録できない価格 ${text} は、別の金額に置き換えず、理由を示して保存を止める`, async ({ page }) => {
			const { dishes } = await openKaraage(page);
			const price = page.getByLabel("価格", { exact: true });
			await price.fill(text);
			await save(page);
			await expect(price).toBeFocused();
			await expect(price).toHaveValue(text);
			await expect(price).toHaveAccessibleDescription(reason);
			expect(sent(dishes, "PATCH")).toHaveLength(0);
			await price.fill("9,999,999");
			await save(page);
			await expect.poll(() => dishes.item(KARAAGE).priceAmount).toBe(9_999_999);
		});

	test("名前が無く、金額だけを入力したサイズ・追加は、通知なしに除かず、名前を入力するまで保存を止める", async ({
		page,
	}) => {
		const { dishes } = await openKaraage(page);
		const count = dishes.item(KARAAGE).options.length;
		await page.getByText("説明・アレルギー・持ち帰りなど").click();
		await page.getByText("サイズ・追加", { exact: true }).click();
		await page.getByRole("button", { name: "サイズ・追加を登録する" }).click();
		const name = page.getByLabel(`名前 ${count + 1}`, { exact: true });
		const amount = page.getByLabel(`金額 ${count + 1}`, { exact: true });
		await amount.fill("100");
		await expect(unsaved(page, "保存していない変更: サイズ・追加")).toBeVisible();
		await save(page);
		await expect(name).toBeFocused();
		await expect(name).toHaveAttribute("aria-invalid", "true");
		await expect(name).toHaveAccessibleDescription("名前を入力してください");
		expect(sent(dishes, "PATCH")).toHaveLength(0);
		await name.fill("大盛り");
		await expect(page.getByText("名前を入力してください")).toHaveCount(0);
		await save(page);
		await expect.poll(() => dishes.item(KARAAGE).options.at(-1)).toMatchObject({ name: "大盛り", priceDelta: 100 });
	});

	for (const [name, before, enter] of [
		[
			"減算を先に選択してから金額を入力した",
			[],
			async (page) => {
				await page.getByRole("button", { name: "サイズ・追加を登録する" }).click();
				await page.getByLabel("名前 1", { exact: true }).fill("小");
				await optionSign(page).selectOption("減算");
				await optionAmount(page).fill("150");
			},
		],
		[
			"登録済みの減算の金額を消してから入力し直した",
			[reduced],
			async (page) => {
				await optionAmount(page).fill("");
				await optionAmount(page).blur();
				await optionAmount(page).fill("150");
			},
		],
		[
			"登録済みの減算の金額を 0 円にしてから入力し直した",
			[reduced],
			async (page) => {
				await optionAmount(page).fill("0");
				await optionAmount(page).blur();
				await optionAmount(page).fill("150");
			},
		],
	] as [string, MenuItem["options"], (page: Page) => Promise<void>][])
		test(`${name}サイズの差額を、加算として保存しない`, async ({ page }, { project }) => {
			const { dishes } = await openKaraage(page, { options: before });
			await page.getByText("説明・アレルギー・持ち帰りなど").click();
			await page.getByText("サイズ・追加", { exact: true }).click();
			await enter(page);
			await expect(optionSign(page).getByRole("option", { selected: true })).toHaveText("減算");
			// 見本の一覧にも、名前と金額を示す
			await showPreview(page, project.name);
			await expect(preview(page).getByText("サイズ・追加: 小 −150円", { exact: true })).toBeVisible();
			await showForm(page, project.name);
			await save(page);
			await expect.poll(() => dishes.item(KARAAGE).options.at(0)?.priceDelta).toBe(-150);
		});

	test("変更を取り消した直後は、誤りのある金額を含めて元に戻せる。次に入力した後は、元に戻す操作を残さない", async ({
		page,
	}) => {
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		const undo = page.getByRole("button", { name: "元に戻す" });
		await nameField(page).fill("若鶏の唐揚げ");
		await lunchPrice(page).fill("58.5");
		await page.locator("main input[type=file]").first().setInputFiles(photo);
		const names = "保存していない変更: 写真・動画、料理名、ランチの価格";
		await expect(unsaved(page, names)).toBeVisible();
		await page.getByRole("button", { name: "変更を取り消す" }).click();
		await expect(toast(page, "変更を取り消しました")).toBeVisible();
		await expect(nameField(page)).toHaveValue(KARAAGE);
		await undo.click();
		await expect(unsaved(page, names)).toBeVisible();
		await expect(nameField(page)).toHaveValue("若鶏の唐揚げ");
		await expect(lunchPrice(page)).toHaveValue("58.5");
		await expect(lunchPrice(page)).toHaveAccessibleDescription("価格は 1 円単位で入力してください");
		await page.getByRole("button", { name: "変更を取り消す" }).click();
		await expect(undo).toBeVisible();
		await lunchPrice(page).fill("600");
		await expect(undo).toHaveCount(0);
		// 画面を離れた後にも残さない
		await page.getByRole("button", { name: "変更を取り消す" }).click();
		await expect(undo).toBeVisible();
		await page
			.getByRole("link", { name: /料理の一覧/ })
			.filter({ visible: true })
			.first()
			.click();
		await expect(page).toHaveURL(/\/menus(\?|$)/);
		await expect(undo).toHaveCount(0);
		expect(sent(dishes, "PATCH")).toHaveLength(0);
	});

	test("保存に失敗した後は、通知を閉じても、保存できていないことを帯に示す。次の入力で消える", async ({
		page,
		guard,
	}) => {
		guard.allow(NETWORK_NOISE);
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		await lunchPrice(page).fill("600");
		dishes.failOnce(/^PATCH \/menu-items$/, { status: 500, code: "INTERNAL" });
		await save(page);
		await page.getByTestId("toast").getByRole("button", { name: "閉じる" }).click();
		// 原因と対処は通知だけに示し、帯には、保存できていないことだけを示す
		const failed = page.getByRole("status").filter({ hasText: /^保存できませんでした/ });
		await expect(failed).toBeVisible();
		await expect(unsaved(page, "保存していない変更: ランチの価格")).toBeVisible();
		await lunchPrice(page).fill("610");
		await expect(failed).toHaveCount(0);
		await save(page);
		await expect.poll(() => dishes.item(KARAAGE).lunchPriceAmount).toBe(610);
	});

	test("価格の補足は、金額がある料理でも、お客様への表示で確認できる", async ({ page }, { project }) => {
		await openKaraage(page);
		await page.getByLabel("価格の補足", { exact: true }).fill("6 個");
		await showPreview(page, project.name);
		await expect(preview(page).getByText("6 個", { exact: true })).toBeVisible();
	});

	test("保存の通知には、保存した後の料理の名前を示す", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		await lunchPrice(page).fill("600");
		// ほかの担当者が、別の項目（料理名）を先に変更していた場合
		dishes.editByOthers(dishes.item(KARAAGE).id, { name: "若鶏の唐揚げ" });
		await save(page);
		await expect(toast(page, "若鶏の唐揚げを保存しました（ランチ 600円・ディナー 680円）")).toBeVisible();
	});

	test("自分が時間帯を、ほかの担当者が価格を変更した場合は、両方を並べて選択する", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const { dishes } = await openKaraage(page);
		await serve(page, "ランチのみ");
		dishes.editByOthers(dishes.item(KARAAGE).id, { lunchPriceAmount: 500 });
		await save(page);
		const notice = page.getByRole("alert").filter({ hasText: "ほかの担当者が先に変更しました" });
		await expect(notice.getByText("ほかの担当者: ランチ 500円・ディナー 680円")).toBeVisible();
		await expect(notice.getByText("自分: ランチのみ")).toBeVisible();
		// 選択するまでは、保存の操作を 1 組だけにする
		await expect(notice.getByRole("button")).toHaveText(["ほかの担当者の内容にする", "自分の内容で保存する"]);
		await expect(saveButton(page)).toHaveCount(0);
		await expect(page.getByRole("button", { name: "変更を取り消す" })).toHaveCount(0);
		await notice.getByRole("button", { name: "自分の内容で保存する" }).click();
		await expect(toast(page, "鶏の唐揚げを保存しました（680円）")).toBeVisible();
		// 画面に表示していた 680 円を、ランチの価格として保存する
		expect(dishes.item(KARAAGE)).toMatchObject({
			servingSlots: ["lunch"],
			priceAmount: 680,
			lunchPriceAmount: null,
		});
	});

	test("自分の内容で保存することを選択した後に通信が失敗しても、再度の保存で、画面に表示している内容を保存する", async ({
		page,
		guard,
	}) => {
		guard.allow(NETWORK_NOISE);
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		await page.getByLabel("ディナーの価格", { exact: true }).fill("700");
		// 価格と提供する時間帯は、1 組の項目として扱う
		dishes.editByOthers(dishes.item(KARAAGE).id, { servingSlots: ["lunch"], lunchPriceAmount: 500 });
		await save(page);
		dishes.failOnce(/^PATCH \/menu-items$/, { status: 500, code: "INTERNAL" });
		await page.getByRole("button", { name: "自分の内容で保存する" }).click();
		// 自分が変更していない側も、保存していない変更として残す
		await expect(saveButton(page)).toBeEnabled();
		await expect(unsaved(page, "保存していない変更: 提供する時間帯、ランチの価格、ディナーの価格")).toBeVisible();
		await expect(unsaved(page, "保存できませんでした")).toBeVisible();
		const both = options(page, "提供する時間帯").getByRole("radio", { name: "ランチとディナー", exact: true });
		await expect(both).toBeChecked();
		await expect(lunchPrice(page)).toHaveValue("580");
		await save(page);
		await expect(toast(page, "鶏の唐揚げを保存しました（ランチ 580円・ディナー 700円）")).toBeVisible();
		expect(dishes.item(KARAAGE)).toMatchObject({
			servingSlots: ["dinner", "lunch"],
			priceAmount: 700,
			lunchPriceAmount: 580,
		});
	});

	test("料理の種類を変更すると、移るものと残るものを件数付きで保存の前に示し、残った件数を保存の後に示す", async ({
		page,
	}) => {
		const { dishes } = await openKaraage(page);
		dishes.posts.linked.push(addedPost(5));
		const moving = page.getByRole("status").filter({ hasText: "保存すると、「焼き鳥」に" });
		await page.getByRole("button", { name: "変更する", exact: true }).click();
		// すぐに入力できるように、検索の欄を選択する
		await expect(page.getByPlaceholder(/種類を検索/)).toBeFocused();
		// 新しい種類を選択するまでは、変更として扱わず、説明も表示しない
		await expect(moving).toHaveCount(0);
		await expect(saveButton(page)).toHaveCount(0);
		await page.getByRole("button", { name: "「唐揚げ」のままにする" }).click();
		await pickCategory(page, "焼き鳥");
		await expect(moving.getByText("保存すると、「焼き鳥」に変わります")).toBeVisible();
		// 影響の大きい、お客様に表示されなくなる投稿とレビューを先頭に示す
		await expect(moving.getByRole("listitem")).toHaveText([
			"お客様の投稿 1件とレビュー 2件は、種類「唐揚げ」の投稿として残り、この料理に表示されなくなります。種類を「唐揚げ」に戻すと、再び表示されます。",
			"店舗の写真・動画 3点と、店舗が追加した投稿 1件の種類が「焼き鳥」になります。",
		]);
		await expect(
			page.getByText(/^見出しは「.+」のままです（見出しは、メニューの中で料理をまとめる名前です）$/),
		).toBeVisible();
		await save(page);
		await expect(
			toast(page, "鶏の唐揚げの種類を「焼き鳥」に変更しました。投稿 1件とレビュー 2件は「唐揚げ」に残っています。"),
		).toBeVisible();
		expect(dishes.item(KARAAGE).dishCategory).toEqual(categoryOf("焼き鳥"));
		await page.getByRole("button", { name: "元に戻す" }).click();
		await expect.poll(() => dishes.item(KARAAGE).dishCategory).toEqual(categoryOf("唐揚げ"));
	});

	test("料理の種類の変更の説明に、該当が無い項目を表示しない。見出しの欄へ移動できる", async ({ page }) => {
		const { dishes } = await openKaraage(page, { media: [] });
		dishes.posts = { linked: [], candidates: [] };
		dishes.reviews.count = 0;
		await pickCategory(page, "焼き鳥");
		const moving = page.getByRole("status").filter({ hasText: "保存すると、「焼き鳥」に変わります" });
		await expect(moving).toHaveAttribute("aria-busy", "false");
		await expect(moving.getByRole("listitem")).toHaveCount(0);
		await expect(moving).not.toContainText(/0(件|点)/);
		await page.getByRole("button", { name: "見出しを変更する" }).click();
		await expect(page.getByRole("combobox", { name: "見出し" })).toBeFocused();
		await save(page);
		await expect(page.getByTestId("toast")).toContainText(/^鶏の唐揚げの種類を「焼き鳥」に変更しました(?!。)/);
	});

	test("残る件数を確認できない場合は、その旨を示す。保存の後も、確認できなかったことを示す", async ({
		page,
		guard,
	}) => {
		guard.allow(NETWORK_NOISE);
		guard.allow(/ERR_CONNECTION_RESET/);
		const shop = await openShop(page, 12);
		await page.route("**/menu-items/*/posts**", (route) => route.abort("connectionreset"));
		await page.route("**/menu-items/*/posts/counts", (route) => route.abort("connectionreset"));
		await shop.go(`/menus/${shop.dishes.item(KARAAGE).id}`);
		await pickCategory(page, "焼き鳥");
		await expect(page.getByText("投稿とレビューの件数を確認できませんでした")).toBeVisible();
		await expect(page.getByRole("button", { name: "件数を再度確認する" })).toBeVisible();
		await save(page);
		await expect(
			toast(
				page,
				"鶏の唐揚げの種類を「焼き鳥」に変更しました。「唐揚げ」に残った投稿とレビューの件数は確認できませんでした",
			),
		).toBeVisible({ timeout: 15_000 });
	});

	test("種類の候補が無い場合は、近い種類の例と、ヘルプからの問い合わせを案内する", async ({ page }) => {
		await openKaraage(page);
		const threads = companyAnswers("empty", { orgId: ORG_ID, storeId: STORE_ID });
		await page.route("**/v1/business/me/support-threads**", (route) => {
			const request = route.request();
			const answer = threads[`${request.method()} ${new URL(request.url()).pathname}`];
			return answer ? route.fulfill({ json: { success: true, data: answer() } }) : route.fallback();
		});
		await page.getByRole("button", { name: "変更する", exact: true }).click();
		await page.getByPlaceholder(/種類を検索/).fill("ラザニア");
		await expect(
			page.getByRole("status").filter({
				hasText:
					"「ラザニア」に一致する種類はありません。近い種類の名前（例: パスタ、ピザ）で検索してください。見つからない場合は、ヘルプからお問い合わせください",
			}),
		).toBeVisible();
		await expect(page.getByRole("listbox")).toHaveCount(0);
		await page.getByRole("link", { name: "ヘルプからお問い合わせください" }).click();
		await expect(page).toHaveURL(/\/app\/help$/);
		// 問い合わせを送信できる。どの画面から開いたかを添え、店舗と料理の ID は送らない
		await page.getByRole("button", { name: "問い合わせる" }).click();
		const dialog = page.getByRole("dialog", { name: "問い合わせる" });
		await dialog.getByRole("textbox", { name: /^件名/ }).fill("料理の種類について");
		await dialog.getByRole("textbox", { name: /^お問い合わせの内容/ }).fill("ラザニアを登録したいです。");
		const sending = page.waitForRequest(
			(request) => request.method() === "POST" && /support-threads$/.test(request.url()),
		);
		await dialog.getByRole("button", { name: "送信する" }).click();
		expect((await sending).postDataJSON()).toMatchObject({ screen: "/app/:id/menus/:id" });
	});

	test("漢字は 1 文字から種類を検索する。かなと英字の 1 文字では検索しない (#2397)", async ({ page }) => {
		await openKaraage(page);
		await page.getByRole("button", { name: "変更する", exact: true }).click();
		const search = page.getByPlaceholder(/種類を検索/);
		const asked: string[] = [];
		page.on("request", (request) => {
			const url = new URL(request.url());
			if (url.pathname.endsWith("/dish-categories")) asked.push(url.searchParams.get("q") ?? "");
		});
		await search.fill("や");
		await page.waitForTimeout(800);
		expect(asked).toEqual([]);
		await search.fill("鳥");
		await expect(page.getByRole("option", { name: "焼き鳥" })).toBeVisible();
		if (process.env.SHOTS)
			await page.screenshot({
				path: `shots/menus/${test.info().project.name}-category-one.png`,
				animations: "disabled",
			});
	});

	test("種類を検索できなかった場合は、候補が無いと示さず、再度入力するように案内する", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		await openKaraage(page);
		await page.route("**/dish-categories?**", (route) => route.abort("connectionreset"));
		guard.allow(/ERR_CONNECTION_RESET/);
		await page.getByRole("button", { name: "変更する", exact: true }).click();
		await page.getByPlaceholder(/種類を検索/).fill("焼き鳥");
		await expect(page.getByText("種類を検索できませんでした。通信の状態を確認し、再度入力してください。")).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByText(/に一致する種類はありません/)).toHaveCount(0);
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

	test("保存の操作は、変更がある間だけ表示する。キーボードで移動した欄が、その下に隠れない", async ({ page }) => {
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		await expect(saveButton(page)).toHaveCount(0);
		const dinnerOnly = options(page, "提供する時間帯").getByRole("radio", { name: "ディナーのみ", exact: true });
		for (const [target, key, field] of [
			[lunchPrice(page), "5", "ランチの価格"],
			[dinnerOnly, "Space", "提供する時間帯"],
		] as const) {
			// 保存の操作が表示される位置から、変更する
			await target.evaluate((node) => {
				node.closest("main")!.scrollBy(0, node.getBoundingClientRect().bottom - innerHeight);
				(node as HTMLElement).focus();
			});
			await target.press(key);
			await expect(saveButton(page)).toBeVisible();
			await expect(unsaved(page, `保存していない変更: ${field}`)).toBeVisible();
			const isShown = () =>
				target.evaluate((node) => {
					const { x, y, width, height } = node.getBoundingClientRect();
					return node.contains(document.elementFromPoint(x + width / 2, y + height - 2));
				});
			await expect.poll(isShown).toBe(true);
			await page.getByRole("button", { name: "変更を取り消す" }).click();
			await expect(saveButton(page)).toHaveCount(0);
		}
		expect(sent(dishes, "PATCH")).toHaveLength(0);
	});

	test("保存の帯に、注意の文と、保存していない項目の名前を示す。幅 390 でも高さを抑える", async ({ page }, {
		project,
	}) => {
		await openKaraage(page, { lunchPriceAmount: 580 });
		const isPhone = project.name === "phone";
		const bar = page.locator("div.fixed").filter({ has: saveButton(page) });
		/** 帯の文を、順に 1 行に収まる数（lines）で示す。幅 390 では全幅で示し、操作をその下の行に置く */
		const expectBar = async (texts: readonly [string, number][], maxHeight: number) => {
			for (const [text, lines] of texts) {
				const line = unsaved(page, text).locator("xpath=ancestor-or-self::p");
				await expect(line).toBeVisible();
				if (!isPhone) continue;
				// 帯が表示される動きの間は、文と操作の位置を別の時点で計測するため、止まるまで計測し直す
				await expect(async () => {
					const box = await boxOf(line);
					expect([text, Math.round(box.height / 18)]).toEqual([text, lines]);
					expect(box.width).toBeGreaterThan(330);
					expect(box.y + box.height).toBeLessThanOrEqual((await boxOf(saveButton(page))).y);
				}).toPass({ timeout: 3000 });
			}
			expect((await boxOf(bar)).height).toBeLessThanOrEqual(isPhone ? maxHeight : 65);
		};
		await lunchPrice(page).fill("600");
		await expectBar([["保存していない変更: ランチの価格", 1]], 100);
		await nameField(page).fill("鶏の唐揚げ（6 個）");
		await page.getByRole("switch", { name: "お客様に公開する" }).click();
		const names = "保存していない変更: 公開の設定、料理名、ランチの価格";
		await expectBar(
			[
				["保存すると非公開になります", 1],
				[names, 1],
			],
			120,
		);
		await page.getByRole("button", { name: "ランチの価格を削除する" }).click();
		// 公開の設定と価格の削除が重なる場合だけ、注意の文を 2 行とする
		await expectBar(
			[
				["保存すると非公開になり、ランチの価格（580円）が削除されます", 2],
				[names, 1],
			],
			145,
		);
		await page.getByRole("switch", { name: "お客様に公開する" }).click();
		await expectBar(
			[
				["保存すると、ランチの価格（580円）が削除されます", 1],
				["保存していない変更: 料理名、ランチの価格", 1],
			],
			120,
		);
		// 両方の価格が無くなる場合は、金額を省略せず、2 行とする
		await serve(page, "ランチのみ");
		await page.getByLabel("価格", { exact: true }).fill("");
		await expectBar([["保存すると、ランチの価格（580円）とディナーの価格（680円）が削除されます", 2]], 145);
		await page.getByRole("button", { name: "変更を取り消す" }).click();
		await nameField(page).fill("鶏の唐揚げ（6 個）");
		await page.getByRole("button", { name: "ランチの価格を削除する" }).click();
		// 5 項目を変更しても、名前を省略しない
		await serve(page, "終日");
		await page.getByLabel("価格の補足", { exact: true }).fill("6 個");
		await pickCategory(page, "焼き鳥");
		await expectBar(
			[
				["保存すると、ランチの価格（580円）が削除されます", 1],
				["保存していない変更: 料理名、料理の種類、提供する時間帯、ランチの価格、価格の補足", 2],
			],
			145,
		);
	});

	test("公開していない料理は、非公開であることと販売状況の両方を示す。説明は、お客様への表示の 1 か所だけに示す", async ({
		page,
	}, { project }) => {
		const { dishes } = await openKaraage(page, { isPublished: false });
		const state = stockState(page, "非公開");
		await expect(state).toHaveText("非公開・販売中");
		await expect(page.getByText(/お客様には表示されません/)).toHaveCount(1);
		// すぐにお客様への表示に反映されるとは示さない
		await openStock(page);
		await expect(
			page.getByText("選択すると、すぐに変わります（保存は不要です）。非公開のため、お客様には表示されません"),
		).toBeVisible();
		await page.keyboard.press("Escape");
		await changeStock(page, "本日のランチだけ売り切れ");
		await expect(state).toContainText(soldOut("非公開・ランチは売り切れ、ディナーは販売中"));
		await showPreview(page, project.name);
		await expect(preview(page).getByText("非公開のため、お客様には表示されません。")).toBeVisible();
		expect(dishes.item(KARAAGE).isPublished).toBe(false);
	});

	test("公開の設定を変更した場合は、保存するまで現在の状態と区別して示す", async ({ page }, { project }) => {
		const { dishes, go } = await openKaraage(page);
		const published = page.getByRole("switch", { name: "お客様に公開する" });
		await published.click();
		await expect(stockState(page, "公開中・販売中")).toBeVisible();
		await showPreview(page, project.name);
		const note = (text: string) => preview(page).getByText(text, { exact: true });
		await expect(note("保存すると非公開になり、お客様には表示されなくなります。")).toBeVisible();
		await expect(page.getByText("非公開のため、お客様には表示されません。")).toHaveCount(0);
		await save(page);
		await expect.poll(() => dishes.item(KARAAGE).isPublished).toBe(false);
		await go(`/menus/${dishes.item(KARAAGE).id}`);
		await published.click();
		await expect(unsaved(page, "保存すると公開になります")).toBeVisible();
		await showPreview(page, project.name);
		await expect(note("保存すると、お客様に表示されます。")).toBeVisible();
		await showForm(page, project.name);
		await page.getByRole("button", { name: "変更を取り消す" }).click();
		await showPreview(page, project.name);
		await expect(note("非公開のため、お客様には表示されません。")).toBeVisible();
	});

	test("任意の項目は、閉じている間だけ設定した内容を示す。アレルギーの未確認を常に示す", async ({ page }) => {
		await openKaraage(page, { servingSlots: [], description: "もも肉を使用" });
		const details = page.getByText("説明・アレルギー・持ち帰りなど");
		const summary = page.getByText(/^アレルギー: 未確認／/);
		await expect(summary).toBeVisible();
		// 項目の名前だけではなく、設定した内容を示す
		await expect(summary).toHaveText(/／説明: もも肉を使用$/);
		await details.click();
		await expect(summary).toBeHidden();
		// 説明と見出しは、1 回開くだけで入力できる
		await expect(page.getByRole("textbox", { name: "説明", exact: true })).toBeVisible();
		await expect(page.getByRole("combobox", { name: "見出し" })).toBeVisible();
		// 掲載する期間を指定していないことを、閉じた行で確認できる
		await expect(page.getByText("期間の指定なし").filter({ visible: true })).toBeVisible();
		const unchecked = page.getByText("未確認", { exact: true }).filter({ visible: true });
		await expect(unchecked).toHaveCount(1);
		// 終日の料理では、時間帯を限定しないサイズ・追加を «終日» と示す
		await page.getByText("サイズ・追加", { exact: true }).click();
		await page.getByRole("button", { name: "サイズ・追加を登録する" }).click();
		await expect(page.getByRole("combobox", { name: "提供する時間帯 1" }).locator("option")).toHaveText([
			"終日",
			"ランチのみ",
			"ディナーのみ",
		]);
		await expectTidy(page);
		await expectAccessible(page);
	});

	test("ほかの担当者が削除した料理を保存した場合は、削除されたことを示し、入力が残ったと案内しない", async ({
		page,
		guard,
	}) => {
		guard.allow(NETWORK_NOISE);
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		await lunchPrice(page).fill("600");
		dishes.removeByOthers(dishes.item(KARAAGE).id);
		await save(page);
		await expect(toast(page, "ほかの担当者が削除したため、鶏の唐揚げを保存できませんでした")).toBeVisible();
		await expect(page.getByText("入力した内容は残っています")).toHaveCount(0);
		await expect(page.getByText("この料理は見つかりません")).toBeVisible();
	});

	test("ほかの担当者の変更を読み直せない場合は、送信を繰り返さず、保存できなかったことを示す", async ({
		page,
		guard,
	}) => {
		guard.allow(NETWORK_NOISE);
		guard.allow(/ERR_CONNECTION_RESET/);
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		let sentCount = 0;
		await page.route("**/menu-items", (route) => {
			if (route.request().method() === "GET") return route.abort("connectionreset");
			sentCount += 1;
			return route.fallback();
		});
		dishes.editByOthers(dishes.item(KARAAGE).id, { description: "もも肉を使用" });
		await lunchPrice(page).fill("600");
		await save(page);
		await expect(
			toast(
				page,
				"鶏の唐揚げを保存できませんでした。入力した内容は残っています。しばらくしてから、再度お試しください。",
			),
		).toBeVisible({ timeout: 30_000 });
		await expect(lunchPrice(page)).toHaveValue("600");
		await expect(saveButton(page)).toBeEnabled();
		expect(sentCount).toBe(1);
	});

	test("元に戻す操作に失敗した場合は、現在の状態を示す", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const { dishes, go } = await openKaraage(page, { lunchPriceAmount: 580 });
		const { id } = dishes.item(KARAAGE);
		await lunchPrice(page).fill("600");
		await save(page);
		const undo = page.getByRole("button", { name: "元に戻す" });
		await undo.waitFor();
		dishes.failOnce(/^PATCH \/menu-items$/, { status: 500, code: "INTERNAL" });
		await undo.click();
		await expect(toast(page, /^鶏の唐揚げを元に戻せませんでした。変更した内容のままです。/)).toBeVisible();
		expect(dishes.item(KARAAGE).lunchPriceAmount).toBe(600);
		await go(`/menus/${id}`);
		await page.getByRole("button", { name: "その他の操作" }).click();
		await page.getByRole("menuitem", { name: /^削除する/ }).click();
		await undo.waitFor();
		dishes.failOnce(/^PATCH \/menu-items$/, { status: 500, code: "INTERNAL" });
		await undo.click();
		await expect(toast(page, /^鶏の唐揚げを元に戻せませんでした。削除されたままです。/)).toBeVisible();
	});

	test("保存の間は、保存していることを示し、取り消しの操作も選択できない", async ({ page }) => {
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		let release = () => {};
		const held = new Promise<void>((done) => (release = done));
		await page.route("**/menu-items", async (route) => {
			if (route.request().method() === "PATCH") await held;
			await route.fallback();
		});
		await lunchPrice(page).fill("600");
		await save(page);
		await expect(page.getByRole("status").filter({ hasText: "保存しています" })).toBeVisible();
		const discard = page.getByRole("button", { name: "変更を取り消す" });
		await expect(discard).toBeDisabled();
		await discard.click({ force: true });
		await expect(lunchPrice(page)).toHaveValue("600");
		// 保存の間に入力した内容は失われるため、入力欄と写真の操作を受け付けない
		await expect(page.locator("main [inert]").filter({ has: lunchPrice(page) })).toHaveCount(1);
		const box = await boxOf(nameField(page));
		await page.mouse.click(box.x + 20, box.y + box.height / 2);
		await page.keyboard.type("大盛り");
		await expect(nameField(page)).toHaveValue(KARAAGE);
		await expect(page.locator("main [inert]").getByText("端末から選択する")).toHaveCount(1);
		// 販売状況の変更と「その他の操作」も、保存が終わるまで受け付けない
		await page.getByText("販売状況を変更する", { exact: true }).click({ force: true });
		await expect(page.getByRole("menuitemradio")).toHaveCount(0);
		release();
		await expect(toast(page, "鶏の唐揚げを保存しました（ランチ 600円・ディナー 680円）")).toBeVisible();
		expect(sent(dishes, "PATCH")).toHaveLength(1);
	});

	test("複製と削除の操作に、投稿の扱いと元に戻す方法を示す", async ({ page }) => {
		await openKaraage(page);
		await page.getByRole("button", { name: "その他の操作" }).click();
		await expect(
			page.getByRole("menuitem", {
				name: /複製する.*非公開で作成します。.*お客様がこの料理を選択した投稿は引き継ぎません/,
			}),
		).toBeVisible();
		await expect(
			page.getByRole("menuitem", {
				name: /削除する.*店舗が追加した投稿も表示されなくなります。.*30 日以内は、料理の一覧から復元できます/,
			}),
		).toBeVisible();
	});

	test("保存していない変更がある場合は、複製と削除の前に確認する", async ({ page }) => {
		const { dishes } = await openKaraage(page, { lunchPriceAmount: 580 });
		await lunchPrice(page).fill("600");
		for (const [operation, title, confirm] of [
			["複製する", "保存していない変更があります", "保存せずに複製する"],
			["削除する", "「鶏の唐揚げ」を削除しますか？", "保存せずに削除する"],
		] as const) {
			await page.getByRole("button", { name: "その他の操作" }).click();
			await page.getByRole("menuitem", { name: new RegExp(`^${operation}`) }).click();
			const dialog = page.getByRole("alertdialog", { name: title });
			await expect(dialog.getByRole("button", { name: confirm })).toBeVisible();
			await dialog.getByRole("button", { name: "編集を続ける" }).click();
			await expect(lunchPrice(page)).toHaveValue("600");
		}
		expect(dishes.received).toHaveLength(0);
		await page.getByRole("button", { name: "その他の操作" }).click();
		await page.getByRole("menuitem", { name: /^削除する/ }).click();
		await page.getByRole("button", { name: "保存せずに削除する" }).click();
		await expect(toast(page, "鶏の唐揚げを削除しました")).toBeVisible();
		await expect(page).toHaveURL(/\/menus(\?|$)/);
		await page.getByRole("button", { name: "元に戻す" }).click();
		await expect.poll(() => dishes.item(KARAAGE)?.lunchPriceAmount).toBe(580);
	});

	test("ランチの価格とランチだけの売り切れがある料理でも、配置が崩れず、読み上げに対応する", async ({ page }) => {
		await openKaraage(page, { lunchPriceAmount: 580, soldOutSlots: ["lunch"] });
		await expect(stockState(page, soldOut("公開中・ランチは売り切れ"))).toBeVisible();
		await expectTidy(page);
		await expectAccessible(page);
	});
});

test.describe("料理の一覧", () => {
	const KARAAGE = "鶏の唐揚げ";
	const row = (page: Page, name: string) =>
		page.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
	const rowStock = (page: Page, name: string, state: string) =>
		page.getByRole("button", { name: `${name}の販売状況を変更する（現在: ${soldOut(state)}）`, exact: true });
	const more = async (page: Page, name: string | RegExp) => {
		await page.getByRole("button", { name: "その他の操作", exact: true }).first().click();
		await page.getByRole("menuitem", { name }).click();
	};
	const choose = async (page: Page, ...names: string[]) => {
		const start = page.getByRole("button", { name: "選択する", exact: true });
		await expect(row(page, names[0])).toBeVisible();
		if (await start.isVisible()) await start.click();
		for (const name of names)
			await page.getByRole("checkbox", { name: `${name}を選択する`, exact: true }).click({ force: true });
	};
	const stockOf = (item: MenuItem) => [item.stock, ...item.soldOutSlots];

	test("売り切れにし、直後に取り消せる", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		await go("/menus");
		await rowStock(page, "鶏の唐揚げ", "販売中").click();
		await page.getByRole("menuitemradio", { name: /^本日は売り切れ/ }).click();
		await expect(toast(page, soldOut("鶏の唐揚げを本日売り切れにしました"))).toBeVisible();
		await expect.poll(() => dishes.item("鶏の唐揚げ").stock).toBe("today");
		await page.getByRole("button", { name: "元に戻す" }).click();
		await expect.poll(() => dishes.item("鶏の唐揚げ").stock).toBe("available");
	});

	test("販売状況の選択肢は、画面の中央の行でも、空きが足りる側に開き、すべて表示する", async ({ page }) => {
		const { dishes, go } = await openShop(page, 40);
		for (const { id, servingSlots } of dishes.catalog.items)
			if (servingSlots.length === 0) dishes.editByOthers(id, { lunchPriceAmount: 580 });
		await go("/menus");
		const buttons = page.getByRole("button", { name: /の販売状況を変更する/ });
		const menu = page.getByRole("menu");
		for (const index of [6, 12, 20]) {
			await buttons.nth(index).evaluate((one) => one.scrollIntoView({ block: "center" }));
			await buttons.nth(index).click();
			await expect(menu).toBeVisible();
			await expect.poll(() => menu.evaluate((one) => one.scrollHeight - one.clientHeight)).toBe(0);
			await page.keyboard.press("Escape");
			await expect(menu).toHaveCount(0);
		}
	});

	test("絞り込んだ料理を選択し、まとめて非公開にして、直後に取り消せる", async ({ page }) => {
		const { dishes, go } = await openShop(page, 40);
		const isPublished = () => dishes.catalog.items.filter((item) => item.isPublished).length;
		const before = isPublished();
		await go("/menus?filter=lunch");
		// ランチとディナーの両方に提供する料理は、対象に含めない
		const lunch = dishes.catalog.items.filter(({ servingSlots }) => servingSlots.join() === "lunch").length;
		await expect(page.getByText(`ランチのみの料理 ${lunch}品を表示`)).toBeVisible();
		await selectShown(page);
		await expect(page.getByText(`${lunch}品を選択中`)).toBeVisible();
		await page.getByRole("button", { name: "非公開にする", exact: true }).click();
		await expect(toast(page, `${lunch}品を非公開にしました`)).toBeVisible();
		expect(isPublished()).toBe(before - lunch);
		await page.getByRole("button", { name: "元に戻す" }).click();
		await expect.poll(isPublished).toBe(before);
	});

	test("ランチの価格と、ランチだけの売り切れを、行の中で確認して変更できる。絞り込みの件数にも含める", async ({
		page,
	}) => {
		const { dishes, go } = await openShop(page, 12);
		dishes.editByOthers(dishes.item(KARAAGE).id, { lunchPriceAmount: 580 });
		await go("/menus");
		await expect(row(page, KARAAGE)).toContainText(/ランチ 580円\s*ディナー 680円/);
		await rowStock(page, KARAAGE, "販売中").click();
		await page.getByRole("menuitemradio", { name: /^本日のランチだけ売り切れ/ }).click();
		await expect.poll(() => stockOf(dishes.item(KARAAGE))).toEqual(["available", "lunch"]);
		await expect(rowStock(page, KARAAGE, "ランチは売り切れ")).toBeVisible();
		await expect(
			page.getByText(/^本日の売り切れは、明日 12\/25（金）の朝 5:00 に自動で販売中に戻ります$/),
		).toBeVisible();
		await expectTidy(page);
		await expectAccessible(page);
		// だし巻き卵（本日は売り切れ）と、ランチだけ売り切れの鶏の唐揚げ
		await page.getByRole("button", { name: /^売り切れ\s*2/ }).click();
		await expect(page.getByText("2品を表示")).toBeVisible();
		await expect(row(page, KARAAGE)).toBeVisible();
	});

	test("まとめて売り切れにする操作では、時間帯ごとの売り切れの対象になる品数を示し、ほかの料理を変更しない", async ({
		page,
	}) => {
		const { dishes, go } = await openShop(page, 12);
		await go("/menus");
		await choose(page, KARAAGE, "刺身の盛り合わせ");
		await page.getByRole("button", { name: "販売状況", exact: true }).click();
		const lunch = page.getByRole("menuitemradio", { name: /^本日のランチだけ売り切れ/ });
		await expect(lunch).toContainText("ランチとディナーの両方に提供する 1品だけを変更します");
		await lunch.click();
		await expect.poll(() => stockOf(dishes.item(KARAAGE))).toEqual(["available", "lunch"]);
		expect(stockOf(dishes.item("刺身の盛り合わせ"))).toEqual(["available"]);
	});

	test("まとめて一方の時間帯だけを売り切れにする前に、もう一方がすべて販売中になることを示す", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		dishes.editByOthers(dishes.item("つくね").id, { soldOutSlots: ["lunch"] });
		await go("/menus");
		await choose(page, KARAAGE, "つくね");
		await page.getByRole("button", { name: "販売状況", exact: true }).click();
		const dinner = page.getByRole("menuitemradio", { name: /^本日のディナーだけ売り切れ/ });
		await expect(dinner).toContainText("ランチはすべて販売中になります。ディナーは");
		await dinner.click();
		for (const name of [KARAAGE, "つくね"])
			await expect.poll(() => stockOf(dishes.item(name))).toEqual(["available", "dinner"]);
	});

	test("まとめて店内の価格を変更する前に、持ち帰り・配達の価格が変わらない品数を示す", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		dishes.editByOthers(dishes.item(KARAAGE).id, { takeoutPriceAmount: 650 });
		await go("/menus");
		await choose(page, KARAAGE, "つくね");
		await page.getByRole("button", { name: "価格", exact: true }).click();
		const dialog = page.getByRole("dialog");
		const note = dialog.getByText("1品は、持ち帰り・配達の価格を別に登録しています");
		await dialog.getByLabel("金額", { exact: true }).fill("50");
		await expect(note).toBeVisible();
		await dialog.getByText("持ち帰り", { exact: true }).click();
		await expect(note).toHaveCount(0);
		await dialog.getByText("店内", { exact: true }).click();
		await dialog.getByRole("button", { name: "2品の価格を変更する" }).click();
		await expect.poll(() => dishes.item(KARAAGE).priceAmount).toBe(730);
		expect(dishes.item(KARAAGE).takeoutPriceAmount).toBe(650);
	});

	test("まとめて値上げする前に、ランチの価格も変わる品数と、両方の価格を示し、どちらの価格も変更する", async ({
		page,
	}) => {
		const { dishes, go } = await openShop(page, 12);
		dishes.editByOthers(dishes.item(KARAAGE).id, { lunchPriceAmount: 580 });
		await go("/menus");
		await choose(page, KARAAGE, "つくね");
		await page.getByRole("button", { name: "価格", exact: true }).click();
		const dialog = page.getByRole("dialog");
		await dialog.getByLabel("金額", { exact: true }).fill("50");
		await expect(dialog.getByText("1品は、ランチとディナーの両方の価格が変わります")).toBeVisible();
		await expect(dialog.getByText(/^ランチ 580円 → 630円$/)).toBeVisible();
		await expect(dialog.getByText(/^ディナー 680円 → 730円$/)).toBeVisible();
		await expectTidy(page);
		await expectAccessible(page);
		await dialog.getByRole("button", { name: "2品の価格を変更する" }).click();
		const prices = () => [dishes.item(KARAAGE).lunchPriceAmount, dishes.item(KARAAGE).priceAmount];
		await expect.poll(prices).toEqual([630, 730]);
		expect(dishes.item("つくね").priceAmount).toBe(270);
		await page.getByRole("button", { name: "元に戻す" }).click();
		await expect.poll(prices).toEqual([580, 680]);
	});

	test("価格を続けて入力する画面で、ランチの価格を変更・追加できる。0円は確認してから保存する", async ({ page }) => {
		const { dishes, go } = await openShop(page, 20);
		// 同じ見出しの 2 品
		const [first, second] = dishes.catalog.items.slice(2, 4).map(({ name }) => name);
		dishes.editByOthers(dishes.item(first).id, { lunchPriceAmount: 580 });
		await go("/menus");
		await more(page, "価格を続けて入力する");
		const price = (name: string, kind: string) => page.getByLabel(`${name} ${kind}`, { exact: true });
		await price(first, "ランチの価格").fill("600");
		// 価格を分けていない料理は、ランチもディナーと同じ価格であることを示す
		await expect(price(second, "ランチの価格")).toHaveAttribute("placeholder", "ディナーと同じ");
		await price(second, "ランチの価格").fill("480");
		await expectTidy(page);
		await expectAccessible(page);
		await page.getByRole("button", { name: "保存する", exact: true }).click();
		await expect.poll(() => dishes.item(first).lunchPriceAmount).toBe(600);
		expect([dishes.item(first).priceAmount, dishes.item(second).lunchPriceAmount]).toEqual([680, 480]);

		await more(page, "価格を続けて入力する");
		await price(first, "ランチの価格").fill("0");
		await page.getByRole("button", { name: "保存する", exact: true }).click();
		const dialog = page.getByRole("alertdialog");
		await expect(dialog.getByText(`${first}のランチの価格を、お客様に 0円と表示します。`)).toBeVisible();
		expect(dishes.item(first).lunchPriceAmount).toBe(600);
		await dialog.getByRole("button", { name: "0円で保存する" }).click();
		await expect.poll(() => dishes.item(first).lunchPriceAmount).toBe(0);
	});

	test("価格を続けて入力する画面で、最初のランチの価格を入力できる。店舗にランチの価格が無い間は、価格の欄を 1 つにする", async ({
		page,
	}) => {
		const { dishes, go } = await openShop(page, 12);
		await go("/menus");
		await more(page, "価格を続けて入力する");
		const lunch = page.getByLabel(`${KARAAGE} ランチの価格`, { exact: true });
		await expect(page.getByLabel(`${KARAAGE} 価格`, { exact: true })).toBeVisible();
		await expect(lunch).toHaveCount(0);
		await page.getByRole("button", { name: "ランチの価格も入力する", exact: true }).click();
		await lunch.fill("580");
		await page.getByRole("button", { name: "保存する", exact: true }).click();
		await expect.poll(() => dishes.item(KARAAGE).lunchPriceAmount).toBe(580);
		expect(dishes.item(KARAAGE).priceAmount).toBe(680);
	});

	for (const [when, isReloaded] of [
		["保存の時点で、ほかの担当者の変更を知らされた後", false],
		["入力の途中で、一覧を読み直した後", true],
	] as const)
		test(`価格を続けて入力する画面では、${when}も、ほかの担当者が変更した価格を元に戻さない`, async ({
			page,
			guard,
		}) => {
			if (!isReloaded) guard.allow(NETWORK_NOISE);
			const { dishes, go } = await openShop(page, 12);
			dishes.editByOthers(dishes.item(KARAAGE).id, { lunchPriceAmount: 580 });
			await go("/menus");
			await more(page, "価格を続けて入力する");
			const price = (kind: string) => page.getByLabel(`${KARAAGE} ${kind}`, { exact: true });
			const save = page.getByRole("button", { name: "保存する", exact: true });
			await price("ランチの価格").fill("600");
			dishes.editByOthers(dishes.item(KARAAGE).id, { priceAmount: 780 });
			if (isReloaded)
				await page.evaluate(() => {
					const now = Date.now.bind(Date);
					Date.now = () => now() + 3_600_000;
					document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
				});
			else await save.click();
			await expect(price("ディナーの価格")).toHaveValue("780");
			await expect(price("ランチの価格")).toHaveValue("600");
			await save.click();
			await expect.poll(() => dishes.item(KARAAGE).lunchPriceAmount).toBe(600);
			expect(dishes.item(KARAAGE).priceAmount).toBe(780);
			const sent = dishes.received.filter(({ method, path }) => method === "PATCH" && path === "/menu-items").at(-1)!;
			expect((sent.body as UpdateItemsInput).items.map(({ set }) => set)).toEqual([{ lunchPriceAmount: 600 }]);
		});

	test("価格を続けて入力する画面で、ディナーの価格だけを空欄にした場合は、理由を示して保存しない", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		dishes.editByOthers(dishes.item(KARAAGE).id, { lunchPriceAmount: 580 });
		await go("/menus");
		await more(page, "価格を続けて入力する");
		const dinner = page.getByLabel(`${KARAAGE} ディナーの価格`, { exact: true });
		await dinner.fill("");
		await page.getByRole("button", { name: "保存する", exact: true }).click();
		await expect(dinner).toBeFocused();
		await expect(dinner).toHaveAttribute("aria-invalid", "true");
		expect(dishes.received).toHaveLength(0);
	});

	test("ディナーのみの料理をまとめて終日に変更する場合は、残っているランチの価格を選択してから変更する", async ({
		page,
	}) => {
		const { dishes, go } = await openShop(page, 12);
		for (const name of [KARAAGE, "つくね"])
			dishes.editByOthers(dishes.item(name).id, {
				servingSlots: ["dinner"],
				lunchPriceAmount: name === KARAAGE ? 580 : null,
			});
		await go("/menus");
		for (const [answer, lunch] of [
			["ランチもディナーの価格にする", null],
			["登録しているランチの価格にする", 580],
		] as const) {
			await choose(page, KARAAGE, "つくね");
			await page.getByRole("main").getByRole("button", { name: "その他", exact: true }).click();
			await page.getByRole("menuitem", { name: "終日", exact: true }).click();
			const dialog = page.getByRole("dialog");
			await expect(dialog.getByText(/ランチ 580円・ディナー 680円/)).toBeVisible();
			await dialog.getByText(answer).click();
			await dialog.getByRole("button", { name: "提供する時間帯を変更する" }).click();
			await expect.poll(() => dishes.item(KARAAGE).servingSlots).toEqual([]);
			expect(dishes.item(KARAAGE).lunchPriceAmount).toBe(lunch);
			expect(dishes.item("つくね").servingSlots).toEqual([]);
			await page.getByRole("button", { name: "元に戻す" }).click();
			await expect.poll(() => dishes.item(KARAAGE).servingSlots).toEqual(["dinner"]);
			expect(dishes.item(KARAAGE).lunchPriceAmount).toBe(580);
		}
	});

	test("複製と削除の前に投稿の扱いを示す。複製した料理は非公開で追加し、削除は直後に取り消せる", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		await go("/menus");
		const open = () =>
			page
				.getByRole("button", { name: `${KARAAGE}の操作`, exact: true })
				.first()
				.click();
		await open();
		await expect(page.getByRole("menuitem", { name: /^複製する.*非公開で作成します/ })).toBeVisible();
		await expect(
			page.getByRole("menuitem", { name: /^削除する.*店舗が追加した投稿も表示されなくなります/ }),
		).toBeVisible();
		await page.getByRole("menuitem", { name: /^複製する/ }).click();
		await expect(toast(page, "鶏の唐揚げを複製しました。複製した料理は非公開です。")).toBeVisible();
		expect(dishes.catalog.items.filter(({ name }) => name === KARAAGE).map(({ isPublished }) => isPublished)).toEqual([
			true,
			false,
		]);
		await open();
		await page.getByRole("menuitem", { name: /^削除する/ }).click();
		await expect(toast(page, /^鶏の唐揚げを削除しました/)).toBeVisible();
		await expect.poll(() => dishes.catalog.items.length).toBe(12);
		await page.getByRole("button", { name: "元に戻す" }).click();
		await expect.poll(() => dishes.catalog.items.length).toBe(13);
	});

	test("見出しを削除しても、料理は見出しの無い料理として残る", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		await go("/menus");
		const { sectionId } = dishes.item(KARAAGE);
		const { name } = dishes.catalog.sections.find(({ id }) => id === sectionId)!;
		await page.getByRole("button", { name: `「${name}」の操作` }).click();
		await page.getByRole("menuitem", { name: /^見出しを削除する.*料理は削除されません/ }).click();
		const confirm = page.getByRole("alertdialog");
		if (await confirm.isVisible()) await confirm.getByRole("button", { name: /削除する/ }).click();
		await expect.poll(() => dishes.catalog.sections.some(({ id }) => id === sectionId)).toBe(false);
		expect(dishes.item(KARAAGE).sectionId).toBeNull();
		await expect(row(page, KARAAGE)).toBeVisible();
	});

	test("保存して一覧に戻ると、変更した料理の行まで移動して示す", async ({ page }) => {
		const { dishes, go } = await openShop(page, 40);
		await go("/menus");
		const last = dishes.catalog.items.at(-1)!;
		await page.getByRole("button", { name: `${last.name}を編集する`, exact: true }).click();
		await page.getByLabel("価格", { exact: true }).fill("777");
		await page.getByRole("button", { name: "保存する", exact: true }).click();
		await expect(page).toHaveURL(/\/menus(\?|$)/);
		const marked = page.locator("[data-marked]");
		await expect(marked).toContainText(last.name);
		await expect(marked).toBeInViewport();
	});

	test("ランチのメニュー全体を停止している間は、一覧と編集の画面に停止中であることを示し、店舗ページの設定へ移動できる", async ({
		page,
	}) => {
		const { dishes, go } = await openShop(page, 12);
		dishes.editByOthers(dishes.item(KARAAGE).id, { lunchPriceAmount: 580 });
		dishes.catalog = { ...dishes.catalog, pausedSlots: ["lunch"] };
		await go("/menus");
		await expect(row(page, KARAAGE)).toContainText("ランチは提供を停止中");
		const notice = page.getByText(/^ランチのメニューの提供を停止しています/);
		await expect(notice).toBeVisible();
		await expect(page.getByRole("main").getByRole("link", { name: /店舗ページ/ })).toHaveAttribute("href", /\/page$/);
		await expectTidy(page);
		await expectAccessible(page);
		await page.getByRole("button", { name: `${KARAAGE}を編集する`, exact: true }).click();
		await expect(page.getByRole("status").filter({ hasText: "ランチは提供を停止中、ディナーは販売中" })).toBeVisible();
	});

	test("一覧から、料理を表計算ファイルに出力できる。権限が無い担当者には表示しない", async ({ page }) => {
		const { go } = await openShop(page, 12);
		await go("/menus");
		await more(page, "表計算ファイルに出力する");
		await expect(page.getByRole("dialog").getByText(/ランチとディナーの価格/)).toBeVisible();
		await expectTidy(page);
		await expectAccessible(page);
	});

	test("価格を続けて入力する画面でも、小数を入力したままの価格を保存しない。取り消すと元の価格に戻る", async ({
		page,
	}) => {
		const { dishes, go } = await openShop(page, 3);
		const [first, second] = dishes.catalog.items.map(({ name }) => name);
		const price = (name: string) => page.getByLabel(`${name} 価格`, { exact: true });
		const original = dishes.item(first).priceAmount;
		await go("/menus");
		await page.getByRole("button", { name: "その他の操作", exact: true }).first().click();
		await page.getByRole("menuitem", { name: "価格を続けて入力する" }).click();
		await price(second).fill("700");
		await price(first).fill("58.5");
		await page.getByRole("button", { name: "保存する", exact: true }).click();
		await expect(price(first)).toBeFocused();
		await expect(price(first)).toHaveValue("58.5");
		expect(dishes.received).toHaveLength(0);
		await page.getByRole("button", { name: "変更を破棄する" }).click();
		await expect(price(first)).toHaveValue(original!.toLocaleString("en"));
		await price(first).fill("585");
		await page.getByRole("button", { name: "保存する", exact: true }).click();
		await expect.poll(() => dishes.item(first).priceAmount).toBe(585);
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

	test("絞り込みの条件と件数、解除の操作を、一覧の先頭に示す。該当が無い場合も解除できる", async ({ page }) => {
		const { go } = await openShop(page, 12);
		await go("/menus?filter=soldOut");
		const clear = page.getByRole("button", { name: "条件を解除する", exact: true });
		await expect(page.getByText("売り切れの料理 1品を表示")).toBeInViewport();
		await expect(clear).toBeInViewport({ ratio: 1 });
		await clear.click();
		await expect(page).toHaveURL(/\/menus$/);
		await expect(row(page, KARAAGE)).toBeVisible();
		await go("/menus?filter=soldOut&q=唐揚げ");
		await expect(page.getByText("条件に一致する料理はありません")).toBeVisible();
		await clear.click();
		await expect(row(page, KARAAGE)).toBeVisible();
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
		await expect(rowStock(page, "鶏の唐揚げ", "販売中")).toBeVisible();
		await expect(page.getByRole("button", { name: "料理を登録する" })).toHaveCount(0);
		await expect(page.getByRole("button", { name: /を編集する$/ })).toHaveCount(0);
		await expect(page.getByRole("button", { name: "選択する", exact: true })).toHaveCount(0);
	});

	test("共用の端末で開けない画面は、操作する端末と、次に開く画面を示す (#2397)", async ({ page }) => {
		const { go } = await openShop(page, 12, { isSharedDevice: true });
		for (const [path, screen, place] of [
			["/courses", "コース", "「メニュー」の「コース」"],
			["/settings/floor", "卓とフロア", "「店舗の設定」の「卓とフロア」"],
		] as const) {
			await go(path);
			await expect(page.getByText(`「${screen}」は、店舗の共用端末では利用できません`)).toBeVisible();
			await expect(page.getByText(new RegExp(`スマートフォンまたはパソコン.+${place}`))).toBeVisible();
		}
		if (process.env.SHOTS)
			await page.screenshot({ path: `shots/menus/${test.info().project.name}-shared.png`, animations: "disabled" });
		await expectTidy(page);
		await expectAccessible(page);
		await page.getByRole("link", { name: "予約台帳を開く" }).click();
		await expect(page).toHaveURL(/\/ledger$/);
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

test.describe("この料理の投稿", () => {
	test("候補を確認して関連付け、直後に取り消せる。お客様が選択した投稿は取り消せない", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		await go(`/menus/${dishes.item("鶏の唐揚げ").id}`);
		await expect(page.getByText("お客様が選択", { exact: true })).toBeVisible();
		await page.getByRole("button", { name: "1件目の候補の投稿を関連付ける" }).click();
		await expect(toast(page, "投稿を関連付けました")).toBeVisible();
		await expect(page.getByRole("button", { name: "2件目の投稿の関連付けを取り消す" })).toBeVisible();
		await page.getByRole("button", { name: "元に戻す" }).click();
		await expect(page.getByRole("button", { name: /の関連付けを取り消す$/ })).toHaveCount(0);
		// お客様の投稿そのものを隠す操作は設けない
		await expect(page.getByRole("button", { name: /投稿を(非表示|削除|隠)/ })).toHaveCount(0);
	});

	test("関連付けた投稿は、3 件とも区分を示し、操作を同じ高さに並べる", async ({ page }, { project }) => {
		const { dishes, go } = await openShop(page, 12);
		dishes.posts.linked.push(addedPost(5));
		await go(`/menus/${dishes.item("鶏の唐揚げ").id}`);
		await page.getByRole("button", { name: "1件目の候補の投稿を関連付ける" }).click();
		for (const origin of ["お客様が選択", "店舗が追加", "店舗が関連付け"])
			await expect(page.getByText(origin, { exact: true })).toBeVisible();
		const unlink = page.getByRole("button", { name: "3件目の投稿の関連付けを取り消す" });
		await expect(unlink).toHaveText("関連付けを取り消す");
		const remove = (await page.getByRole("button", { name: "2件目の投稿を削除する" }).boundingBox())!;
		const cancel = (await unlink.boundingBox())!;
		expect(cancel.height).toBeCloseTo(remove.height, 0);
		// 幅 390 では 2 列で表示するため、3 件目は次の行になる
		if (project.name !== "phone") expect(cancel.y).toBeCloseTo(remove.y, 0);
		await expectTidy(page);
	});

	test("店舗が追加した投稿は、結果を確認してから削除する。元に戻せないため、取り消しを案内しない", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		dishes.posts.linked.push(addedPost(5));
		await go(`/menus/${dishes.item("鶏の唐揚げ").id}`);
		await expect(page.getByText("店舗が追加", { exact: true })).toBeVisible();
		const remove = page.getByRole("button", { name: "2件目の投稿を削除する" });
		await remove.click();
		const dialog = page.getByRole("alertdialog", { name: "店舗が追加した投稿を削除しますか？" });
		await expect(dialog.getByText(/お客様に表示されなくなります。.*「SNSの投稿を追加する」から登録/)).toBeVisible();
		await expectAccessible(page);
		await dialog.getByRole("button", { name: "キャンセル" }).click();
		await expect(remove).toBeVisible();
		expect(dishes.received).toHaveLength(0);
		await remove.click();
		await dialog.getByRole("button", { name: "削除する" }).click();
		await expect(toast(page, "店舗が追加した投稿を削除しました")).toBeVisible();
		await expect(page.getByText("店舗が追加", { exact: true })).toHaveCount(0);
		await expect(page.getByRole("button", { name: "元に戻す" })).toHaveCount(0);
		// 候補にも戻らない。本物の API も、関連付けの操作を 404 とする（api の menu-dishes.int-spec.ts）
		await expect(page.getByRole("button", { name: /の候補の投稿を関連付ける$/ })).toHaveCount(2);
	});

	test("候補にある、店舗が追加した投稿を関連付けた場合も、元に戻せない操作を案内しない", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		const { linkedBy: _by, linkedMs: _ms, ...post } = addedPost(5);
		dishes.posts.candidates.unshift(post);
		await go(`/menus/${dishes.item("鶏の唐揚げ").id}`);
		await page.getByRole("button", { name: "1件目の候補の投稿を関連付ける" }).click();
		await expect(toast(page, "投稿を関連付けました")).toBeVisible();
		await expect(page.getByRole("button", { name: "2件目の投稿を削除する" })).toBeVisible();
		await expect(page.getByRole("button", { name: "元に戻す" })).toHaveCount(0);
	});

	/** 写真・動画の欄から、SNS の投稿を追加する。料理を保存するまでは登録しない */
	const addSnsPost = async (page: Page) => {
		await page.getByRole("button", { name: "SNSの投稿を追加する" }).click();
		const dialog = page.getByRole("dialog", { name: "SNSの投稿を追加する" });
		await dialog.getByRole("textbox").fill("https://www.instagram.com/p/new/");
		await dialog.getByRole("button").last().click();
		await dialog.getByRole("button", { name: "この投稿を追加する" }).click();
	};
	const pendingPosts = (page: Page) =>
		page
			.getByRole("region", { name: /^(保存時に「この料理の投稿」へ追加するSNSの投稿|追加できなかったSNSの投稿.*)$/ })
			.getByRole("listitem");

	test("SNSの投稿だけを追加して保存した場合も、保存の結果を示す。元に戻せないため、取り消しを案内しない", async ({
		page,
	}) => {
		const { dishes, go } = await openShop(page, 12);
		await go(`/menus/${dishes.item("鶏の唐揚げ").id}`);
		await addSnsPost(page);
		await expect(pendingPosts(page)).toHaveCount(1);
		expect(dishes.received.filter(({ path }) => path === "/videos")).toHaveLength(0);
		await page.getByRole("button", { name: "保存する", exact: true }).click();
		await expect(toast(page, "鶏の唐揚げを保存しました")).toBeVisible();
		await expect(page.getByRole("button", { name: "元に戻す" })).toHaveCount(0);
		await expect(page).toHaveURL(/\/menus(\?|$)/);
		expect(dishes.received.map(({ method, path }) => `${method} ${path}`)).toEqual([
			"POST /videos/preview",
			"POST /videos",
		]);
	});

	test("SNSの投稿を追加できなかった場合は、入力した投稿を残し、保存できた項目と区別して示す", async ({
		page,
		guard,
	}) => {
		guard.allow(NETWORK_NOISE);
		const { dishes, go } = await openShop(page, 12);
		await go(`/menus/${dishes.item("鶏の唐揚げ").id}`);
		const save = () => page.getByRole("button", { name: "保存する", exact: true }).click();
		const fail = () => dishes.failOnce(/^POST \/videos$/, { status: 500, code: "INTERNAL" });
		await addSnsPost(page);
		fail();
		await save();
		await expect(
			toast(page, /^鶏の唐揚げにSNSの投稿を追加できませんでした。入力した投稿は残っています。/),
		).toBeVisible();
		await expect(pendingPosts(page)).toHaveCount(1);
		await expect(page.getByRole("heading", { name: /^追加できなかったSNSの投稿/ })).toBeVisible();
		// 通知が、残した投稿に重ならない
		await expect
			.poll(async () => {
				const post = (await pendingPosts(page).boundingBox())!;
				return post.y >= 0 && post.y + post.height <= (await page.getByTestId("toast").boundingBox())!.y;
			})
			.toBe(true);
		await page.getByLabel("価格", { exact: true }).fill("700");
		fail();
		await save();
		await expect(
			toast(page, /^鶏の唐揚げは保存しましたが、SNSの投稿を追加できませんでした。入力した投稿は残っています。/),
		).toBeVisible();
		await expect(pendingPosts(page)).toHaveCount(1);
		expect(dishes.item("鶏の唐揚げ").priceAmount).toBe(700);
		await save();
		await expect(toast(page, "鶏の唐揚げを保存しました")).toBeVisible();
		await expect(page).toHaveURL(/\/menus(\?|$)/);
		// 保存済みの価格を、再び送信しない
		expect(dishes.received.filter(({ method }) => method === "PATCH")).toHaveLength(1);
	});

	test("本人確認が完了していない店舗では、追加した投稿が下書きであることを示す", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		dishes.catalog = { ...dishes.catalog, canPublish: false };
		await go(`/menus/${dishes.item("鶏の唐揚げ").id}`);
		await addSnsPost(page);
		await page.getByRole("button", { name: "保存する", exact: true }).click();
		await expect(
			toast(page, "鶏の唐揚げにSNSの投稿を下書きで追加しました。店舗の本人確認が完了すると、お客様に表示します。"),
		).toBeVisible();
	});

	test("再生できない投稿は、お客様に表示されないことが分かるように示す", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		dishes.posts.linked.push({ ...addedPost(5), playback: "not_playable" });
		await go(`/menus/${dishes.item("鶏の唐揚げ").id}`);
		await expect(page.getByText("再生できません", { exact: true })).toHaveCount(1);
	});

	test("投稿の操作に失敗した場合は、現在の状態を示す", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const { dishes, go } = await openShop(page, 12);
		await go(`/menus/${dishes.item("鶏の唐揚げ").id}`);
		dishes.failOnce(/^PUT .+\/posts\//, { status: 500, code: "INTERNAL" });
		await page.getByRole("button", { name: "1件目の候補の投稿を関連付ける" }).click();
		await expect(
			toast(page, "投稿を関連付けられませんでした。候補の投稿に残っています。しばらくしてから、再度お試しください。"),
		).toBeVisible();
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
		// 確認が残っていても、ほかの料理は登録できる
		await expect(page.getByText("残り 3品")).toBeVisible();
		await expect(page.getByText("確認が必要な 3品は登録しません")).toBeVisible();
		await expect(register(page, 3)).toBeEnabled();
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

	/** 登録済みの鶏の唐揚げ（680 円）・つくね（220 円）と、価格・時間帯の異なる表 */
	const table = (...rows: string[][]) =>
		[["見出し", "料理名", "価格", "提供の時間帯"], ...rows].map((row) => row.join("\t")).join("\n");
	async function pasteTable(page: Page, ...rows: string[][]): Promise<void> {
		await paste(page, table(...rows));
		await page.getByRole("button", { name: /確認の表に追加する$/ }).click();
	}
	const treatment = (page: Page, name: string, choice: string) =>
		page.getByRole("radiogroup", { name: `${name}の扱い` }).getByText(choice, { exact: true });
	const KARAAGE = "鶏の唐揚げ";

	test("登録済みの料理と価格だけが違う行は、両方の価格を示し、扱いを選択した料理だけを登録する", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		await go("/menus/import");
		await pasteTable(
			page,
			["揚げ物", KARAAGE, "580", "ランチ"],
			["焼き物", "つくね", "250", ""],
			["焼き物", "ポテトサラダ", "500", ""],
			["おすすめ", "季節の天ぷら", "1280", ""],
		);
		await expect(page.getByText("残り 3品")).toBeVisible();
		await expect(page.getByText("登録済みの料理と価格が異なります")).toHaveCount(3);
		await expectTidy(page);
		await expectAccessible(page);
		// ランチの価格として加える・価格を更新する。ポテトサラダは選択せずに残す
		await treatment(page, KARAAGE, "ランチの価格として加える").click();
		await expect(page.getByText("登録済みの料理の価格を ランチ 580円・ディナー 680円 に更新します")).toBeVisible();
		await treatment(page, "つくね", "価格を更新する").click();
		await expect(page.getByText("登録済みの料理の価格を 250円 に更新します")).toBeVisible();
		await expect(page.getByText("確認が必要な 1品は登録しません")).toBeVisible();
		await page.getByRole("button", { name: "1品を登録し、2品を更新する" }).click();
		const prices = () =>
			[KARAAGE, "つくね", "ポテトサラダ"].map((name) => {
				const { priceAmount, lunchPriceAmount } = dishes.item(name);
				return [priceAmount, lunchPriceAmount];
			});
		await expect.poll(prices).toEqual([
			[680, 580],
			[250, null],
			[460, null],
		]);
		await expect.poll(() => dishes.item("季節の天ぷら")).toBeTruthy();
		expect(dishes.item("季節の天ぷら")).toMatchObject({ priceAmount: 1280, isPublished: false });
		expect(dishes.item(KARAAGE).isPublished).toBe(true);
		// 確認が残る行だけが、この画面に残る
		await expect(page.getByText("残り 1品")).toBeVisible();
		await expect(page.getByRole("textbox", { name: /^ポテトサラダの/ }).first()).toBeVisible();
		await expect(page.getByRole("radiogroup", { name: "つくねの扱い" })).toHaveCount(0);
		await page.getByRole("button", { name: "更新を元に戻す" }).click();
		await expect.poll(prices).toEqual([
			[680, null],
			[220, null],
			[460, null],
		]);
	});

	test("別の料理として登録する場合と、登録しない場合は、登録済みの料理を変更しない", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		await go("/menus/import");
		await pasteTable(page, ["揚げ物", KARAAGE, "980", ""], ["焼き物", "つくね", "250", ""]);
		await treatment(page, KARAAGE, "別の料理として登録する").click();
		await treatment(page, "つくね", "登録しない").click();
		await expect(page.getByText("すべて確認済みです")).toBeVisible();
		await register(page, 1).click();
		await expect
			.poll(() => dishes.catalog.items.filter(({ name }) => name === KARAAGE).map(({ priceAmount }) => priceAmount))
			.toEqual([680, 980]);
		expect(dishes.item("つくね").priceAmount).toBe(220);
		expect(dishes.received.some(({ method }) => method === "PATCH")).toBe(false);
	});

	test("ランチとディナーの行にある同じ料理を、1 品にまとめて登録する。まとめずに登録することもできる", async ({
		page,
	}) => {
		const { dishes, go } = await openShop(page, 0);
		await go("/menus/import");
		await pasteTable(
			page,
			["定食", "焼き魚定食", "980", "ランチ"],
			["定食", "焼き魚定食", "1280", "ディナー"],
			["定食", "天丼", "880", "ランチ"],
			["定食", "天丼", "1180", "ディナー"],
		);
		await expect(
			page.getByText("ランチとディナーの行を 1品にまとめます（ランチ 980円・ディナー 1,280円）"),
		).toBeVisible();
		await treatment(page, "天丼", "別の料理として登録する").click();
		await register(page, 3).click();
		await expect
			.poll(() =>
				dishes.catalog.items.map((item) => [item.name, item.servingSlots, item.lunchPriceAmount, item.priceAmount]),
			)
			.toEqual([
				["焼き魚定食", ["lunch", "dinner"], 980, 1280],
				["天丼", ["lunch"], null, 880],
				["天丼", ["dinner"], null, 1180],
			]);
	});

	test("ランチとディナーのメニュー表を分けて読み取った場合は、時間帯を選択すると 1 品にまとめる", async ({ page }) => {
		const { dishes, go } = await openShop(page, 0);
		await go("/menus/import");
		await paste(page, "【定食】\n焼き魚定食 980");
		await page.getByRole("button", { name: "文章・表を貼り付ける" }).click();
		await paste(page, "【定食】\n焼き魚定食 1280");
		// 同じ料理かを区別できない行は、時間帯または扱いを選択するまで登録しない
		await expect(page.getByText("残り 1品")).toBeVisible();
		await expect(register(page, 1)).toBeEnabled();
		await expectTidy(page);
		const slots = (name: string) => page.getByRole("combobox", { name: `${name}の料理を提供する時間帯`, exact: true });
		await slots("貼り付けた内容").selectOption("ランチのみ");
		await slots("貼り付けた内容 2").selectOption("ディナーのみ");
		await register(page, 1).click();
		await expect.poll(() => dishes.catalog.items.length).toBe(1);
		expect(dishes.item("焼き魚定食")).toMatchObject({
			servingSlots: ["lunch", "dinner"],
			lunchPriceAmount: 980,
			priceAmount: 1280,
		});
	});

	test("読み取った料理の、時間帯とランチの価格を、その場で修正して登録する", async ({ page }) => {
		const { dishes, go } = await openShop(page, 0);
		await go("/menus/import");
		await paste(page, "【一品料理】\nポテトサラダ 460\nだし巻き卵 580");
		await page.getByLabel("だし巻き卵のランチの価格").fill("480");
		await page.getByRole("combobox", { name: "ポテトサラダを提供する時間帯" }).selectOption("ディナーのみ");
		await expect(page.getByLabel("ポテトサラダのランチの価格")).toHaveCount(0);
		await register(page, 2).click();
		await expect.poll(() => dishes.catalog.items.length).toBe(2);
		expect(dishes.item("だし巻き卵")).toMatchObject({ priceAmount: 580, lunchPriceAmount: 480, servingSlots: [] });
		expect(dishes.item("ポテトサラダ")).toMatchObject({
			priceAmount: 460,
			lunchPriceAmount: null,
			servingSlots: ["dinner"],
		});
	});

	test("同じ料理名で価格だけが違う行は、扱いを選択するまで登録しない", async ({ page }) => {
		const { dishes, go } = await openShop(page, 0);
		await go("/menus/import");
		await paste(page, "【定食】\n鮭の塩焼き 780\n豚の角煮 880\n鮭の塩焼き 980\n豚の角煮 1080");
		await expect(page.getByText("残り 2品")).toBeVisible();
		await expect(page.getByText("確認が必要な 2品は登録しません")).toBeVisible();
		await expect(register(page, 2)).toBeEnabled();
		await treatment(page, "鮭の塩焼き", "別の料理として登録する").click();
		await treatment(page, "豚の角煮", "登録しない").click();
		await expect(page.getByText("すべて確認済みです")).toBeVisible();
		await register(page, 3).click();
		await expect
			.poll(() => dishes.catalog.items.map(({ name, priceAmount }) => [name, priceAmount]))
			.toEqual([
				["鮭の塩焼き", 780],
				["豚の角煮", 880],
				["鮭の塩焼き", 980],
			]);
	});

	test("ランチの行の価格で更新する場合は、ディナーの価格も変わることを、選択する前に示す", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		await go("/menus/import");
		await pasteTable(page, ["揚げ物", KARAAGE, "580", "ランチ"]);
		const choices = page.getByRole("radiogroup", { name: `${KARAAGE}の扱い` }).getByRole("radio");
		await expect(choices.first()).toHaveAccessibleName("ランチの価格として加える");
		await treatment(page, KARAAGE, "ランチもディナーも 580円にする").click();
		await page.getByRole("button", { name: "1品を更新する" }).click();
		await expect.poll(() => dishes.item(KARAAGE).priceAmount).toBe(580);
		expect(dishes.item(KARAAGE).lunchPriceAmount).toBeNull();
	});

	for (const [answer, lunch] of [
		["ランチ 580円・ディナー 680円にする", 580],
		["ランチもディナーも 680円にする", null],
	] as const)
		test(`商品番号のある表で、ディナーのみの料理を終日に変更する場合は、残っているランチの価格を確認する（${answer}）`, async ({
			page,
		}) => {
			const { dishes, go } = await openShop(page, 12);
			const { id } = dishes.item(KARAAGE);
			dishes.editByOthers(id, { servingSlots: ["dinner"], lunchPriceAmount: 580 });
			await go("/menus/import");
			await paste(page, `商品番号\t料理名\t価格\t提供の時間帯\n${id}\t${KARAAGE}\t680\t`);
			await page.getByRole("button", { name: /確認の表に追加する$/ }).click();
			await expect(page.getByText("残り 1品")).toBeVisible();
			await expect(page.getByText("以前に登録したランチの価格（580円）が残っています")).toBeVisible();
			await expect(page.getByRole("button", { name: /を登録する$/ }).last()).toBeDisabled();
			await expectTidy(page);
			await expectAccessible(page);
			await page.getByText(answer, { exact: true }).click();
			await page.getByRole("button", { name: "1品を更新する" }).click();
			await expect.poll(() => dishes.item(KARAAGE).servingSlots).toEqual([]);
			expect(dishes.item(KARAAGE)).toMatchObject({ lunchPriceAmount: lunch, priceAmount: 680 });
		});

	test("ランチとディナーで価格の異なる同じ名前のサイズは、表で価格を変更しても、それぞれの時間帯に残る", async ({
		page,
	}) => {
		const { dishes, go } = await openShop(page, 12);
		const { id } = dishes.item(KARAAGE);
		const size = (priceDelta: number, servingSlot: "lunch" | "dinner") => ({
			kind: "size" as const,
			name: "大盛り",
			priceDelta,
			servingSlot,
		});
		dishes.editByOthers(id, { options: [size(100, "lunch"), size(200, "dinner")] });
		const sheet = (sizes: string) => `商品番号\t料理名\t価格\tサイズ別の価格\n${id}\t${KARAAGE}\t680\t${sizes}`;
		await go("/menus/import");
		await paste(page, sheet("大盛り 800円"));
		await page.getByRole("button", { name: /確認の表に追加する$/ }).click();
		await expect(page.getByText("同じ名前のサイズの件数が異なり", { exact: false })).toBeVisible();
		await expect(page.getByRole("button", { name: /を登録する$/ }).last()).toBeDisabled();
		await expectTidy(page);
		await page.getByRole("button", { name: "最初から読み取る" }).click();
		await page.getByRole("button", { name: "破棄する", exact: true }).click();
		await paste(page, sheet("大盛り 800円 / 大盛り 900円"));
		await page.getByRole("button", { name: /確認の表に追加する$/ }).click();
		await page.getByRole("button", { name: "1品を更新する" }).click();
		await expect.poll(() => dishes.item(KARAAGE).options).toEqual([size(120, "lunch"), size(220, "dinner")]);
	});

	test("登録済みの内容と同じ料理だけの場合は、登録する料理が無いことを示す", async ({ page }) => {
		const { dishes, go } = await openShop(page, 12);
		await go("/menus/import");
		await pasteTable(page, ["揚げ物", KARAAGE, "680", ""]);
		await expect(page.getByText("登録済みの内容と同じ料理（1品）")).toBeVisible();
		await expect(page.getByText("すべて確認済みです")).toHaveCount(0);
		await expect(page.getByRole("button", { name: /を登録する$/ }).last()).toBeDisabled();
		expect(dishes.received.some(({ path }) => path === "/menu-items")).toBe(false);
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
