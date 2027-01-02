import { expect, type Locator, type Page } from "@playwright/test";

/**
 * 台帳の画面を «店の人がすること» の言葉で動かす。台帳を触る試験は、画面の作りではなくここを呼ぶ。
 * 大きさごとの違い（スマホには右の詳細が無い・指とマウス）は、この中で吸収する。
 */
export class Ledger {
	readonly timeline: Locator;
	readonly pending: Locator;
	constructor(
		readonly page: Page,
		readonly root = "/app/demo",
	) {
		this.timeline = page.getByTestId("timeline");
		this.pending = page.getByTestId("pending-count");
	}
	private get isPhone(): boolean {
		return this.page.viewportSize()!.width < 768;
	}
	async open(query = ""): Promise<void> {
		await this.page.goto(`${this.root}/ledger${query}`);
		await expect(this.timeline).toBeVisible({ timeout: 20_000 });
	}
	card(name: string): Locator {
		return this.timeline.locator("[data-card]", { hasText: name });
	}
	/** 予約の詳細。スマホでは下から出る面になる */
	get panel(): Locator {
		return this.isPhone ? this.page.getByRole("dialog") : this.page.getByTestId("reservation-panel");
	}
	toast(text: string | RegExp): Locator {
		return this.page.getByTestId("toast").filter({ hasText: text });
	}

	async create(guest: { name: string; phone?: string; party?: number }): Promise<void> {
		// スマホでは下の移動の真ん中、ほかは台帳の右上
		const add = this.isPhone
			? this.page.getByRole("link", { name: "予約登録" })
			: this.page.getByRole("button", { name: "予約を登録する" });
		await add.first().click();
		const form = this.page.getByRole("dialog", { name: "予約の登録" });
		await form.getByLabel("お名前").fill(guest.name);
		if (guest.phone) await form.getByLabel(/^電話番号/).fill(guest.phone);
		if (guest.party) await form.getByRole("button", { name: `${guest.party}名`, exact: true }).click();
		await form.getByRole("button", { name: /^(予約を登録する|仮予約で登録する|折り返し連絡として登録する)$/ }).click();
		await expect(form).toBeHidden();
		await expect(this.card(guest.name)).toBeVisible();
	}
	async select(name: string): Promise<void> {
		if (await this.panel.filter({ hasText: name }).isVisible()) return;
		await this.card(name).click();
		await expect(this.panel).toContainText(name);
	}
	async closePanel(): Promise<void> {
		if (await this.panel.isVisible()) await this.panel.getByRole("button", { name: "閉じる" }).click();
		await expect(this.panel).toBeHidden();
	}
	async press(name: string, action: string): Promise<void> {
		await this.select(name);
		await this.panel.getByRole("button", { name: action, exact: true }).click();
	}
	/** その予約の札が載っている卓（つなげて使っているなら、いちばん上） */
	async tableOf(name: string): Promise<string> {
		const card = this.page.locator("[data-card]", { hasText: name });
		const lane = this.timeline.locator("[data-lane]").filter({ has: card }).first();
		return (await lane.locator("[data-lane-label] > :first-child").textContent())!;
	}
	/**
	 * これからの予約も、いまの客も無い卓のうち、その予約にいちばん近いもの。入れる・動かす・早く来た、のどれでも
	 * ぶつからない。遠い卓は、札と行き先が同じ画面に入らず、動かして置けない
	 */
	async emptyTable(near: string): Promise<string> {
		const live = this.page.locator("[data-card]:not([data-status=left])");
		const lanes = this.timeline.locator("[data-lane]").filter({ hasNot: live });
		const { y } = (await this.card(near).boundingBox())!;
		const far = await lanes.evaluateAll(
			(items, at) => items.map((item) => Math.abs(item.getBoundingClientRect().top - at)),
			y,
		);
		const nearest = lanes.nth(far.indexOf(Math.min(...far)));
		return (await nearest.locator("[data-lane-label] > :first-child").textContent())!;
	}
	/** 満席に近い店で、これからの 1 組だけが使っている卓を空ける。店の人が取り消したときと同じ押し方で */
	async makeRoom(tables: number): Promise<void> {
		for (let count = 0; count < tables; count++) {
			const ids = await this.timeline.locator("[data-lane]").evaluateAll((lanes) =>
				lanes.flatMap((lane) => {
					const cards = [...lane.querySelectorAll<HTMLElement>("[data-card]:not([data-status=left])")];
					const [only, second] = cards;
					return only?.dataset.status === "confirmed" && !second ? [only.dataset.card!] : [];
				}),
			);
			const card = this.timeline.locator(`[data-card="${ids[0]}"]`);
			await card.click();
			await this.panel.getByRole("button", { name: "その他" }).click();
			await this.page.getByRole("menuitem", { name: "予約をキャンセルする" }).click();
			await this.page
				.getByRole("dialog", { name: /キャンセルしますか/ })
				.getByRole("button", { name: "予約をキャンセルする" })
				.click();
			// 画面の外の卓の札は描かれないので、札の数では確かめられない
			await expect(this.page.getByTestId("panel-status")).toHaveText("キャンセル");
			await this.closePanel();
			await expect(card).toHaveCount(0);
		}
	}
	async changeTable(name: string, table: string): Promise<void> {
		await this.press(name, "卓を変更する");
		const picker = this.page.getByRole("dialog", { name: /卓の選択/ });
		await picker.getByRole("button", { name: new RegExp(`^${table}\\s`) }).click();
		await expect(picker).toBeHidden();
	}

	/** 札を指（またはマウス）で、別の卓へ動かす。時刻は変えない */
	async dragTo(name: string, table: string, by: "touch" | "mouse"): Promise<void> {
		const card = this.card(name);
		// 画面の端で持つと台帳が送られて行き先が動き、下の端では通知が札に重なる。札と行き先を中ほどへ寄せてから持つ
		await card.scrollIntoViewIfNeeded();
		const middleOf = async (item: Locator) => {
			const box = (await item.boundingBox())!;
			return box.y + box.height / 2;
		};
		const between = ((await middleOf(card)) + (await middleOf(this.lane(table)))) / 2;
		await this.timeline.evaluate((el, y) => el.scrollBy(0, y), between - (await middleOf(this.timeline)));
		const hand = by === "touch" ? await touchHand(this.page) : mouseHand(this.page);
		const box = (await card.boundingBox())!;
		const x = box.x + Math.min(40, box.width / 2);
		await hand.lift(x, box.y + box.height / 2);
		await expect(this.page.getByTestId("drag-ghost")).toBeVisible();
		const lane = (await this.lane(table).boundingBox())!;
		const y = lane.y + 26;
		await hand.move(x, y);
		const frame = this.page.getByTestId("drop-frame");
		// 枠は 1 コマ遅れて付いてくるので、行き先に着いたことを確かめてから離す
		await expect.poll(async () => Math.abs((await frame.boundingBox())!.y + 22 - y)).toBeLessThan(12);
		await hand.drop();
		await expect(this.page.getByTestId("drag-ghost")).toBeHidden();
	}
	lane(table: string): Locator {
		return this.timeline.locator("[data-lane]").filter({
			has: this.page.locator("[data-lane-label] > :first-child").getByText(table, { exact: true }),
		});
	}
}

type Hand = {
	lift: (x: number, y: number) => Promise<void>;
	move: (x: number, y: number) => Promise<void>;
	drop: () => Promise<void>;
};
function mouseHand(page: Page): Hand {
	const { mouse } = page;
	return {
		lift: async (x, y) => {
			await mouse.move(x, y);
			await mouse.down();
			await mouse.move(x + 6, y + 4, { steps: 3 });
			await mouse.move(x, y);
		},
		move: (x, y) => mouse.move(x, y, { steps: 12 }),
		drop: () => mouse.up(),
	};
}
/** Playwright の touchscreen は tap しか無い。長押しして動かすのは、ブラウザへ直に伝える */
async function touchHand(page: Page): Promise<Hand> {
	const session = await page.context().newCDPSession(page);
	let at = { x: 0, y: 0 };
	const send = (type: "touchStart" | "touchMove" | "touchEnd") =>
		session.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [at] });
	return {
		lift: async (x, y) => {
			at = { x, y };
			await send("touchStart");
			await page.waitForTimeout(400);
		},
		move: async (x, y) => {
			const from = at;
			for (let step = 1; step <= 12; step++) {
				at = { x: from.x + ((x - from.x) * step) / 12, y: from.y + ((y - from.y) * step) / 12 };
				await send("touchMove");
			}
		},
		drop: async () => {
			await send("touchEnd");
			await session.detach();
		},
	};
}
