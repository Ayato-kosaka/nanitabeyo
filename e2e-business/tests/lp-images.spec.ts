import { mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { IMAGE_SOURCES, IMAGES } from "../../app-business/app/features/lp/site/images";
import { DAY, KEY, openGuestPages } from "../support/guestPages";
import { expect, NETWORK_NOISE, test } from "../support/test";

const FOLDER = resolve(__dirname, "../../app-business/public/lp");
type Listed = { file: string; width: number; height: number; source: keyof typeof IMAGE_SOURCES; alt?: string };
const LISTED: readonly Listed[] = Object.values(IMAGES);

test("店舗向けサイトの画像は、すべて一覧にあり、出所・使用の条件・大きさが正しい", async ({ page }, info) => {
	test.skip(info.project.name !== "pc", "ファイルの確認のため、1 回だけ実行する");
	const files = readdirSync(FOLDER).filter((file) => !file.endsWith(".woff2"));
	expect(files.sort()).toEqual(LISTED.map((image) => image.file).sort());
	await page.goto("/ping.txt");
	for (const { file, width, height, source, alt } of LISTED) {
		const { title, license } = IMAGE_SOURCES[source];
		expect(title && license, file).toBeTruthy();
		// 人の線画とロゴは飾りとして扱い、画面の画像には内容の説明を付ける
		if (source === "screen" || source === "app") expect(alt, file).toBeTruthy();
		const size = await page.evaluate(async (src) => {
			const image = new Image();
			image.src = src;
			await image.decode();
			return [image.naturalWidth, image.naturalHeight];
		}, `/lp/${file}`);
		// 線画（SVG）の大きさは、縦横比で決まる
		expect(size[0]! / size[1]!, file).toBeCloseTo(width / height, 2);
		if (!file.endsWith(".svg")) expect(size, file).toEqual([width, height]);
	}
});

/*
#2194 【設計】店舗向けサイトに載せる画面の画像を、動作する見本の台帳から撮る。描き起こした画面は、
アプリが変わった日から事実と違う絵になる。検査ではないので、LP_IMAGES が無いときは実行しない。
画像の名前は images.ts と同じ。ledger-small は、ledger を縮小する。幅を images.ts の値に合わせて WebP にし、
public/lp/ に置く。

    LP_IMAGES=/tmp/lp pnpm --filter e2e-business exec playwright test tests/lp-images.spec.ts --project=pc
*/
const out = resolve(process.env.LP_IMAGES ?? "shots/lp");
/** 画像の時刻。夜の営業の途中で、来店前・着席中・遅れの予約が並ぶ */
const MINUTES_AFTER_START = 50;

test.describe("画像の撮影", () => {
	test.skip(!process.env.LP_IMAGES, "店舗向けサイトの画像を撮影するときだけ実行する");
	test.use({ deviceScaleFactor: 2, colorScheme: "light", reducedMotion: "reduce", hasTouch: true } as object);

	type Area = { x: number; y: number; width: number; height: number };
	const save = async (page: Page, name: string, clip?: Area) => {
		mkdirSync(out, { recursive: true });
		await page.addStyleTag({ content: "*{caret-color:transparent!important}" });
		await page.evaluate(() => document.fonts.ready);
		await page.waitForTimeout(600);
		await expect(page.getByRole("alert")).toHaveCount(0);
		await page.screenshot({ path: join(out, `screen-${name}.png`), animations: "disabled", clip });
	};
	const boxOf = async (target: Locator) => (await target.boundingBox())!;
	const timeline = (page: Page) => page.getByTestId("timeline");

	/** 見本の予約台帳を開く。見本であることは、サイトの本文に書いてあるため、画面の上の帯は隠す */
	const hideDemoBar = (page: Page) =>
		page.getByText("デモを表示しています").evaluate((text) => (text.parentElement!.style.display = "none"));
	const openLedger = async (page: Page, width: number, height: number) => {
		await page.addInitScript((offset) => {
			const now = Date.now.bind(Date);
			const Shifted = Date;
			Shifted.now = () => now() + offset;
			globalThis.Date = new Proxy(Shifted, {
				construct: (target, args) => Reflect.construct(target, args.length > 0 ? args : [Shifted.now()]),
			});
		}, MINUTES_AFTER_START * 60_000);
		await page.setViewportSize({ width, height });
		await page.goto("/app/demo/ledger");
		await page.locator("[data-card]").first().waitFor();
		await page.getByRole("button", { name: "確認済みにする" }).first().click();
	};
	const fillBooking = async (page: Page, party: string, time: string, name?: string) => {
		await page
			.locator("a, button")
			.filter({ hasText: /予約を登録する|予約登録/, visible: true })
			.first()
			.click();
		await page.getByRole("button", { name: party, exact: true }).click();
		await page.getByRole("button", { name: new RegExp(`^${time}`) }).click();
		if (name) await page.getByRole("combobox", { name: /お名前/ }).fill(name);
	};
	const closeToast = async (page: Page, text: RegExp) => {
		await page.getByText(text).first().waitFor();
		await page.getByRole("button", { name: "閉じる" }).last().click();
		await expect(page.getByText(text)).toHaveCount(0);
	};
	/** 夜の予約が 1 つの画像に収まる、最も縮小した時間軸。幅の狭い画面では、縮小のボタンが「その他」の中にある */
	const useNarrowScale = (page: Page) => page.addInitScript(() => localStorage.setItem("ledger-zoom", "24"));
	/** 指定した卓の行を見出しの直下に、営業の終わりの少し前（back の幅だけ左）を右端に合わせる。説明に使わない未配席の行は隠す */
	const showRows = async (page: Page, table: string, back: number) => {
		await timeline(page).evaluate(
			(element, [name, back]) => {
				const lanes = [...element.querySelectorAll<HTMLElement>("[data-lane]")];
				const row = lanes.find((each) => each.textContent?.startsWith(name))!;
				const loose = [...element.querySelectorAll<HTMLElement>(".sticky")].find((each) =>
					each.textContent?.startsWith("未配席"),
				);
				if (loose) loose.style.display = "none";
				element.scrollLeft = element.scrollWidth;
				element.scrollLeft -= back;
				element.scrollTop += row.getBoundingClientRect().top - element.getBoundingClientRect().top - 40;
			},
			[table, back] as const,
		);
		await page.waitForTimeout(400);
	};

	test("予約台帳", async ({ page }) => {
		await openLedger(page, 1120, 779);
		await hideDemoBar(page);
		await save(page, "ledger", { x: 0, y: 0, width: 1120, height: 778.5 });
	});

	test("席の移動の前と後", async ({ page }) => {
		await useNarrowScale(page);
		await openLedger(page, 600, 700);
		await hideDemoBar(page);
		const crop = async (name: string) => {
			await showRows(page, "T3", 24);
			const { y } = await boxOf(timeline(page));
			await save(page, name, { x: 0, y, width: 600, height: 300 });
		};
		await crop("seating-before");
		await fillBooking(page, "4名", "20:30", "西村 早苗");
		await expect(page.getByTestId("seat-result")).toContainText("T7 から T4 へ移動します");
		await page.getByRole("button", { name: "予約を登録する", exact: true }).last().click();
		await closeToast(page, /予約を登録しました/);
		await crop("seating-after");
	});

	test("通信が切れている間の登録", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		await openLedger(page, 900, 539);
		await page.getByTestId("demo-cut").click();
		const strip = page.getByText("インターネットに接続されていません").locator("xpath=../..");
		await strip.waitFor();
		await hideDemoBar(page);
		await fillBooking(page, "4名", "21:30", "森 沙織");
		// 前後の予約が、画像の端で途切れない卓を選択する
		await page.getByRole("combobox", { name: "卓", exact: true }).selectOption({ label: "T4（4名）" });
		await page.getByRole("button", { name: "仮予約で登録する" }).click();
		await closeToast(page, /仮予約として登録しました/);
		const card = page.locator("[data-card]").filter({ hasText: "森 沙織" });
		const around = async (height: number) => {
			const { x, y, width } = await boxOf(card);
			return { x: x - 3, y: y - 3.5, width: width + 6, height };
		};
		await timeline(page).evaluate((element) => {
			element.scrollLeft = element.scrollWidth;
			element.scrollLeft -= 60;
			element.scrollTop = 52 * 3;
		});
		await save(page, "offline");
		await save(page, "offline-card", await around(51));
	});

	test("予約の登録", async ({ page }) => {
		await openLedger(page, 1050, 668);
		await hideDemoBar(page);
		await fillBooking(page, "4名", "19:00");
		await expect(page.getByTestId("seat-result")).toContainText("T7 に配席します");
		const panel = page.getByRole("dialog");
		await panel.getByText("人数", { exact: true }).evaluate((label) => {
			let box = label.parentElement!;
			while (box.scrollHeight <= box.clientHeight || getComputedStyle(box).overflowY === "visible")
				box = box.parentElement!;
			box.scrollTop += label.getBoundingClientRect().top - box.getBoundingClientRect().top - 14;
		});
		await save(page, "booking");
	});

	test("お客様の予約ページ", async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 690 });
		await openGuestPages(page, { booking: "open" });
		await page.goto(`/r/${KEY}?date=${DAY}&party=2`);
		await page.getByText("19:00").first().waitFor();
		// 試験の店名は折り返しを見るために長い。サイトでは、台帳の画像と同じ見本の店の名前にする
		await page.getByText(/^炭火焼鳥と土鍋ごはん/).evaluateAll((names) => {
			for (const name of names) name.textContent = "炉ばた 灯り";
		});
		await save(page, "guest");
	});

	/*
	#2238 【設計】スマートフォンの表示では、画面の一部だけを、端末での文字の大きさ（12px 以上）のまま使う。
	切り出すときに、次の部分を除く。ledger-rows・offline-rows: 左のメニューと定員の列、最初の予約より前の時刻。
	seating-part: 同じ部分と、T7・T4 のほかの行。floor: T4・T5 の行と、登録した後の通知のほかの部分（左右の端は、地の色を延ばす）。
	booking-part:「ほかの時刻」の行。guest-part: 人数と日付の部分。ledger-list: 夜の 3 件のほかの行。
	*/
	test.describe("スマートフォンの表示で使う部分", () => {
		test.use({ deviceScaleFactor: 3 });
		test("予約台帳", async ({ page }) => {
			await useNarrowScale(page);
			await openLedger(page, 900, 640);
			await hideDemoBar(page);
			await showRows(page, "T1", 0);
			await save(page, "ledger-rows");
			await page.setViewportSize({ width: 300, height: 2600 });
			await page.goto("/app/demo/ledger/list");
			await page.getByRole("button", { name: "着席する" }).first().waitFor();
			await hideDemoBar(page);
			await save(page, "ledger-list");
		});

		test("席の移動の後", async ({ page }) => {
			await useNarrowScale(page);
			await openLedger(page, 900, 700);
			await hideDemoBar(page);
			await fillBooking(page, "4名", "20:30", "西村 早苗");
			await expect(page.getByTestId("seat-result")).toContainText("T7 から T4 へ移動します");
			await page.getByRole("button", { name: "予約を登録する", exact: true }).last().click();
			await closeToast(page, /予約を登録しました/);
			await showRows(page, "T4", 0);
			await save(page, "seating-part");
		});

		test("通信が切れている間の登録", async ({ page, guard }) => {
			guard.allow(NETWORK_NOISE);
			await useNarrowScale(page);
			await openLedger(page, 900, 820);
			// 前後の卓の予約が、画像の左端で途切れない日付
			for (const date of ["12月25日", "12月26日"]) {
				await page.getByRole("button", { name: "翌日" }).click();
				await page.getByText(date).waitFor();
			}
			await page.getByTestId("demo-cut").click();
			await hideDemoBar(page);
			await fillBooking(page, "4名", "17:00", "森 沙織");
			await page.getByRole("button", { name: "仮予約で登録する" }).click();
			await closeToast(page, /仮予約として登録しました/);
			await showRows(page, "T6", 0);
			await save(page, "offline-rows");
		});

		test("フロア", async ({ page }) => {
			// 端末の枠の内側に、T4・T5 の行が収まる幅
			await openLedger(page, 332, 900);
			await page.goto("/app/demo/ledger/floor");
			await hideDemoBar(page);
			// 登録した予約が、画像に入る卓（T5）へ、ほかの予約の移動なしに配席される日付と時刻
			for (const date of ["12月25日", "12月26日"]) {
				await page.getByRole("button", { name: "翌日" }).click();
				await page.getByText(date).waitFor();
			}
			await fillBooking(page, "4名", "17:15", "森 沙織");
			await expect(page.getByTestId("seat-result")).toContainText("T5 に配席します");
			await page.getByRole("button", { name: "予約を登録する", exact: true }).last().click();
			await page.getByText(/登録しました（T5）/).waitFor();
			await page.getByRole("slider").fill(String(17 * 60 + 15));
			await save(page, "floor");
		});

		test("予約の登録", async ({ page }) => {
			await openLedger(page, 250, 1000);
			await hideDemoBar(page);
			await fillBooking(page, "4名", "19:00");
			await expect(page.getByTestId("seat-result")).toContainText("T7 に配席します");
			await page.waitForTimeout(600);
			await page
				.getByText("時刻", { exact: true })
				.last()
				.evaluate((label) => {
					for (let box = label.parentElement; box; box = box.parentElement) box.scrollLeft = 0;
				});
			const from = await boxOf(page.getByText("時刻", { exact: true }).last());
			const to = await boxOf(page.getByTestId("seat-result"));
			const y = from.y - 10;
			await save(page, "booking-part", { x: from.x - 8, y, width: 234, height: to.y + to.height + 10 - y });
		});

		test("お客様の予約ページ", async ({ page }) => {
			await page.setViewportSize({ width: 282, height: 1100 });
			await openGuestPages(page, { booking: "open" });
			// 夜の時刻だけを、文字が 12px より小さくなる注記（残りわずか）の無い状態で表示する
			await page.route(/\/v1\/restaurants\/[^/]+\/booking\/slots/, async (route) => {
				const startMs = Date.parse(`${DAY}T17:00:00+09:00`);
				const slots = Array.from({ length: 9 }, (_, index) => {
					const start = startMs + index * 30 * 60_000;
					const state = { isFew: false, isAvailable: true, reason: null, shortStay: null };
					return { startMs: start, endMs: start + 2 * 3_600_000, minute: 17 * 60 + index * 30, ...state };
				});
				await route.fulfill({
					json: { success: true, data: { date: DAY, slots, dayReason: null, alternatives: null } },
				});
			});
			await page.goto(`/r/${KEY}?date=${DAY}&party=2`);
			await page.getByText("19:00").first().waitFor();
			await save(page, "guest-part");
		});
	});
});
