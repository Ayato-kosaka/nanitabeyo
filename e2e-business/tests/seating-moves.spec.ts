import type { Locator, Page } from "@playwright/test";
import type { Mutation } from "@shared/contracts/ledger";
import { daysIn } from "@shared/domain/analytics";
import { expectAccessible, expectTidy } from "../support/checks";
import { Ledger } from "../support/ledger";
import { after, contestedLedger, movableLedger, namesOf, slotAt, type Movable } from "../support/moves";
import { openStore, type FakeStore } from "../support/store";
import { expect, NETWORK_NOISE, test, TODAY } from "../support/test";

/** #2302 配席の確定後に、席を移して受ける予約と、#2303 お断りの記録 */
const isShooting = !!process.env.SHOTS;
const shoot = async (page: Page, shot: string) => {
	await page.evaluate(() => document.fonts.ready);
	if (!isShooting) return;
	await page.screenshot({ path: `shots/moves/${test.info().project.name}-${shot}.png`, animations: "disabled" });
};
const inspect = async (page: Page, shot: string) => {
	await shoot(page, shot);
	await expectTidy(page);
	await expectAccessible(page);
};
const clock = (minute: number) => `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`;
/** ほかの端末で、移す予約の卓を固定する */
const lockOf = ({ proposal }: Movable): Mutation["command"] => ({
	type: "seating.lock",
	reservationId: proposal.moves[0]!.reservationId,
	lock: "table",
});
const nameOf = ({ state }: Movable, id: string) => state.reservations[id]!.guestName!;
/** 移す予約を固定すると、別の予約を移す案に変わる時刻 */
const changeable = () =>
	movableLedger((found) =>
		Boolean(slotAt(after(found.state, lockOf(found))!, found.minute, found.partySize)?.moveProposal),
	);
const seatsOf = (store: FakeStore, id: string) => (store.state.seats[id] ?? []).map((seat) => seat.tableId);
const creates = (store: FakeStore) =>
	store.received.flatMap(({ command }) => (command.type === "reservation.create" ? [command] : []));

/** 台帳の上に予約の登録画面を開き、人数と時刻を選択する */
async function openForm(
	page: Page,
	store: FakeStore,
	{ minute, partySize }: Pick<Movable, "minute" | "partySize">,
): Promise<Locator> {
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	const isPhone = page.viewportSize()!.width < 768;
	await page
		.getByRole(isPhone ? "link" : "button", { name: isPhone ? "予約登録" : "予約を登録する" })
		.first()
		.click();
	const form = page.getByRole("dialog", { name: "予約の登録" });
	await form.getByRole("button", { name: `${partySize}名`, exact: true }).click();
	await form.getByRole("button", { name: new RegExp(`^${clock(minute)} `) }).click();
	return form;
}
/** 通知が、画面の下部に固定した登録の欄に重なっていないこと */
async function expectActionsClear(page: Page): Promise<void> {
	const toast = page.getByTestId("toast");
	await expect(toast).toBeVisible();
	const bar = page.getByTestId("decline").locator("..");
	await expect
		.poll(async () => {
			const [note, actions] = [(await toast.boundingBox())!, (await bar.boundingBox())!];
			return note.y + note.height <= actions.y;
		})
		.toBe(true);
}
const reviewOf = (page: Page) => page.getByRole("dialog", { name: "席の移動の確認" });
const rowsIn = (area: Locator) => area.getByTestId("moves").locator("tbody tr");

test("席を移せば入る時刻を区別して示し、移す予約と前後の卓を確認した場合だけ登録する @smoke", async ({ page }) => {
	const found = changeable();
	const store = await openStore(page, { ledger: found.state });
	const form = await openForm(page, store, found);
	const time = form.getByRole("button", { name: `${clock(found.minute)} 席の移動が必要`, exact: true });
	await expect(time).toHaveAttribute("aria-pressed", "true");
	await expect(time).toContainText("席の移動が必要");
	const table = namesOf(found.state, found.proposal.tableIds);
	const result = form.getByTestId("seat-result");
	await expect(result).toContainText(`${table} に入ります（席の移動が必要）`);
	await expect(rowsIn(result)).toHaveCount(found.proposal.moves.length);
	// 時刻を選んだ直後に、スクロールしなくても移す予約の内訳が見える
	await expect(rowsIn(result).last()).toBeInViewport({ ratio: 1 });
	await shoot(page, "form-picked");
	await form.getByLabel("お名前").fill("久遠寺 透子");
	await inspect(page, "form");

	// お名前が無いまま押したときは、入力の必要な欄へ移る
	await form.getByLabel("お名前").fill("");
	await form.getByRole("button", { name: "席の移動を確認する" }).click();
	await expect(form.getByText("お名前を入力してください")).toBeInViewport();
	await expect(form.getByLabel("お名前")).toBeFocused();
	await form.getByLabel("お名前").fill("久遠寺 透子");

	// 確認の画面を開いただけ・閉じただけでは登録しない
	await form.getByRole("button", { name: "席の移動を確認する" }).click();
	const review = reviewOf(page);
	const move = found.proposal.moves[0]!;
	await expect(review).toContainText(`${clock(found.minute)} 久遠寺 透子 様 ${found.partySize}名`);
	await expect(rowsIn(review)).toContainText([nameOf(found, move.reservationId)]);
	await expect(rowsIn(review).first()).toContainText(namesOf(found.state, move.from));
	await expect(rowsIn(review).first()).toContainText(namesOf(found.state, move.to));
	await inspect(page, "review");
	await review.getByRole("button", { name: "戻る" }).click();
	await expect(review).toBeHidden();
	await expect(form.getByLabel("お名前")).toHaveValue("久遠寺 透子");
	expect(creates(store)).toHaveLength(0);

	await form.getByRole("button", { name: "席の移動を確認する" }).click();
	await review.getByRole("button", { name: "席を移して登録する" }).click();
	await expect(form).toBeHidden();
	await expect(
		page.getByTestId("toast").filter({ hasText: `久遠寺 透子 様の予約を登録しました（${table}）` }),
	).toBeVisible();
	const [created] = creates(store);
	expect(created).toMatchObject({ confirmedMoves: { tableIds: found.proposal.tableIds } });
	expect(seatsOf(store, move.reservationId)).toEqual(move.to);

	// 移した予約は、配席の確認の変更点に出て、印刷し直せる
	await page.goto(`${store.root}/seating`);
	const changes = page.getByTestId("seating-changes").getByRole("listitem");
	const moved = changes.filter({ hasText: nameOf(found, move.reservationId) });
	await expect(moved).toBeVisible({ timeout: 20_000 });
	await expect(moved).toContainText("席を空けるため移動");
	await expect(page.getByRole("link", { name: "予約一覧を印刷する" })).toBeVisible();
	const added = changes.filter({ hasText: "久遠寺 透子" });
	await expect(added).toBeVisible();
	// 「戻す」が無い行（追加）でも、種別の列の位置がほかの行とそろう
	const columnOf = async (row: Locator, label: string) =>
		(await row.getByText(label, { exact: true }).boundingBox())!.x;
	expect(await columnOf(added, "追加")).toBeCloseTo(await columnOf(moved, "移動"), 0);
	await moved.scrollIntoViewIfNeeded();
	await inspect(page, "changes");
});

test("確認した後に配席が変わっていたら、新しい案を示し、確認し直してから登録する", async ({ page }) => {
	const found = changeable();
	const store = await openStore(page, { ledger: found.state });
	const form = await openForm(page, store, found);
	await form.getByLabel("お名前").fill("久遠寺 透子");
	await form.getByRole("button", { name: "席の移動を確認する" }).click();
	const review = reviewOf(page);
	const before = nameOf(found, found.proposal.moves[0]!.reservationId);
	await expect(rowsIn(review)).toContainText([before]);

	// 送る瞬間に、ほかの端末がその予約の卓を固定する
	store.before = () => {
		store.before = null;
		store.apply(lockOf(found));
	};
	await review.getByRole("button", { name: "席を移して登録する" }).click();
	await expect(review.getByRole("alert")).toContainText("配席が変わったため、移す予約を更新しました");
	await expect(rowsIn(review).filter({ hasText: before })).toHaveCount(0);
	expect(store.state.reservations[creates(store)[0]!.id]).toBeUndefined();
	await inspect(page, "review-updated");

	await review.getByRole("button", { name: "席を移して登録する" }).click();
	await expect(form).toBeHidden();
	const sent = creates(store);
	expect(sent).toHaveLength(2);
	expect(seatsOf(store, sent[1]!.id).length).toBeGreaterThan(0);
	// 断られた 1 回目は、画面で伝えたので «送れなかった操作» に残さない
	await expect(page.getByText(/送信できなかった操作/)).toHaveCount(0);
});

test("確認した後に入らなくなった場合は、登録せずに次の操作を示す", async ({ page }) => {
	const found = changeable();
	const store = await openStore(page, { ledger: found.state });
	const form = await openForm(page, store, found);
	await form.getByLabel("お名前").fill("久遠寺 透子");
	await form.getByRole("button", { name: "席の移動を確認する" }).click();
	const review = reviewOf(page);
	// 移す候補の予約をすべて固定する
	store.before = () => {
		store.before = null;
		for (const row of Object.values(store.state.reservations)) {
			if (row.status === "confirmed") store.apply({ type: "seating.lock", reservationId: row.id, lock: "table" });
		}
	};
	await review.getByRole("button", { name: "席を移して登録する" }).click();
	await expect(review.getByRole("alert")).toContainText("この時刻は席を移しても入りません");
	await expect(review.getByRole("button", { name: "席を移して登録する" })).toHaveCount(0);
	await inspect(page, "review-gone");
	await review.getByRole("button", { name: "戻る" }).click();

	// 満席の時刻のまま、1 回の操作でお断りとして記録できる
	await expect(form.getByTestId("seat-result")).toHaveAttribute("data-placed", "false");
	const record = form.getByRole("button", { name: `${clock(found.minute)} ${found.partySize}名のお断りを記録する` });
	await expect(record).toBeEnabled();
});

test("空席の時刻を登録する直前にほかの端末がその席を使った場合は、登録画面を閉じずに席の移動を確認する @smoke", async ({
	page,
}) => {
	const found = contestedLedger();
	const store = await openStore(page, { ledger: found.state });
	const form = await openForm(page, store, found);
	await expect(form.getByTestId("seat-result")).toHaveAttribute("data-placed", "true");
	await form.getByLabel("お名前").fill("久遠寺 透子");
	store.before = () => {
		store.before = null;
		expect(store.apply(found.other).outcome).toBe("applied");
	};
	await form.getByRole("button", { name: "予約を登録する" }).click();
	const review = reviewOf(page);
	await expect(review.getByRole("alert")).toContainText("ほかの端末の登録により、この時刻の空席がなくなりました");
	await expect(rowsIn(review).first()).toBeVisible();
	expect(store.state.reservations[creates(store)[0]!.id]).toBeUndefined();
	await inspect(page, "review-taken");

	await review.getByRole("button", { name: "席を移して登録する" }).click();
	await expect(form).toBeHidden();
	await expect(page.getByTestId("toast").filter({ hasText: "久遠寺 透子 様の予約を登録しました" })).toBeVisible();
	const sent = creates(store);
	expect(sent.map(({ id }) => id)).toEqual([sent[0]!.id, sent[0]!.id]);
	expect(seatsOf(store, sent[0]!.id).length).toBeGreaterThan(0);
	await expect(page.getByText(/送信できなかった操作/)).toHaveCount(0);
});

test("通信の切断中に登録し、席の移動が必要になった予約は、内容を引き継いで登録し直せる", async ({ page, guard }) => {
	guard.allow(NETWORK_NOISE);
	const found = contestedLedger();
	const store = await openStore(page, { ledger: found.state });
	const form = await openForm(page, store, found);
	await form.getByLabel("お名前").fill("久遠寺 透子");
	await form.getByLabel("電話番号").fill("09012345678");
	store.isCut = true;
	await form.getByRole("button", { name: /^(予約を登録する|仮受付で登録する|折り返しで受け付ける)$/ }).click();
	await expect(form).toBeHidden({ timeout: 40_000 });
	// サーバーの回答が届いていないため、登録の完了ではなく、未確定であることを通知する
	await expect(page.getByTestId("toast")).toContainText(/久遠寺 透子 様の予約.*未確定です/);
	await expect(created(page)).toHaveCount(0);
	expect(store.apply(found.other).outcome).toBe("applied");
	store.isCut = false;

	const open = page.getByRole("button", { name: "内容を確認する" }).first();
	await expect(open).toBeVisible({ timeout: 20_000 });
	await open.click();
	const list = page.getByRole("dialog", { name: "送信できなかった操作" });
	await expect(list).toContainText("席を移すと受けられます");
	// 同じ内容を送り直しても断られるため、再送信は出さない
	await expect(list.getByRole("button", { name: "再送信する" })).toHaveCount(0);
	await inspect(page, "rejected");
	await list.getByRole("button", { name: "内容を引き継いで登録し直す" }).click();

	const main = page.getByRole("main");
	// 台帳の札の読み上げ（「お名前なし 2名…」）と一致しないように、入力欄だけを探す
	await expect(main.locator("form").getByLabel("お名前")).toHaveValue("久遠寺 透子");
	await expect(main.getByLabel("電話番号")).toHaveValue("090-1234-5678");
	await expect(main.getByTestId("seat-result")).toContainText("席の移動が必要");
	await expect(page.getByTestId("toast")).toBeHidden();
	await inspect(page, "retry-form");
	await main.getByRole("button", { name: "席の移動を確認する" }).click();
	await reviewOf(page).getByRole("button", { name: "席を移して登録する" }).click();
	await expect(page).toHaveURL(/\/ledger\?date=/);
	const ids = new Set(creates(store).map(({ id }) => id));
	expect(ids.size).toBe(1);
	expect(seatsOf(store, [...ids][0]!).length).toBeGreaterThan(0);
	await expect(page.getByText(/送信できなかった操作/)).toHaveCount(0);
});

/** 席の移動を確認し、登録を押したときに通信が切れた状態 */
async function cutOnConfirm(page: Page) {
	const found = changeable();
	const store = await openStore(page, { ledger: found.state });
	const form = await openForm(page, store, found);
	await form.getByLabel("お名前").fill("久遠寺 透子");
	await form.getByRole("button", { name: "席の移動を確認する" }).click();
	const review = reviewOf(page);
	store.isCut = true;
	await review.getByRole("button", { name: "席を移して登録する" }).click();
	await expect(review.getByRole("alert")).toContainText("席を移して登録できたかを確認できません", { timeout: 20_000 });
	return { found, store, form, review };
}
const created = (page: Page) => page.getByTestId("toast").filter({ hasText: "予約を登録しました" });

test("確認した席の移動の送信中に通信が切れた場合は、完了を通知せず、回復後の結果を確認画面で示す（#2302）@smoke", async ({
	page,
	guard,
}) => {
	guard.allow(NETWORK_NOISE);
	const { found, store, form, review } = await cutOnConfirm(page);
	await expect(created(page)).toHaveCount(0);
	expect(creates(store)).toHaveLength(0);
	// 登録できたかが分からない間は、同じ予約をもう一度送る操作を出さない
	await expect(review.getByRole("button", { name: "席を移して登録する" })).toHaveCount(0);
	await inspect(page, "review-unanswered");

	store.isCut = false;
	await expect(form).toBeHidden({ timeout: 40_000 });
	await expect(created(page)).toContainText(namesOf(found.state, found.proposal.tableIds));
	const { reservationId, to } = found.proposal.moves[0]!;
	expect(seatsOf(store, reservationId)).toEqual(to);
	expect(creates(store)).toHaveLength(1);
});

test("通信の切断が長く、席の移動が行われなかった場合は、席を確保できなかった予約として示す（#2302）", async ({
	page,
	guard,
}) => {
	guard.allow(NETWORK_NOISE);
	const { found, store, form, review } = await cutOnConfirm(page);
	// 結果を待たずに閉じても、未確定であることを通知する
	await review.getByRole("button", { name: "閉じる" }).last().click();
	await expect(form).toBeHidden();
	await expect(page.getByTestId("toast")).toContainText("久遠寺 透子 様の予約は未確定です");
	await inspect(page, "ledger-unconfirmed");

	store.elapse(60_000);
	store.isCut = false;
	const strip = page.getByTestId("returned-strip");
	await expect(strip).toContainText("配席できなかった予約が 1件 あります", { timeout: 40_000 });
	await expect(created(page)).toHaveCount(0);
	await strip.getByRole("button", { name: "確認する" }).click();
	const list = page.getByRole("dialog", { name: "接続の回復後に変更された予約" });
	await expect(list.getByRole("listitem").filter({ hasText: "久遠寺 透子" })).toContainText("未配席です");
	const { reservationId, from, to } = found.proposal.moves[0]!;
	const kept = list.getByRole("listitem").filter({ hasText: nameOf(found, reservationId) });
	await expect(kept).toContainText(`${namesOf(found.state, to)} → ${namesOf(found.state, from)}`);
	await inspect(page, "returned");
	expect(seatsOf(store, reservationId)).toEqual(from);
});

test("登録の結果を待つ間は、確認画面を閉じる操作を無効にし、処理中であることを示す", async ({ page }) => {
	const found = changeable();
	const store = await openStore(page, { ledger: found.state });
	const form = await openForm(page, store, found);
	await form.getByLabel("お名前").fill("久遠寺 透子");
	await form.getByRole("button", { name: "席の移動を確認する" }).click();
	const review = reviewOf(page);
	let answer = () => {};
	const held = new Promise<void>((resolve) => (answer = resolve));
	await page.route("**/mutations", async (route) => {
		await held;
		await route.fallback();
	});
	await review.getByRole("button", { name: "席を移して登録する" }).click();
	await expect(review.getByRole("button", { name: "登録しています" })).toBeVisible();
	await expect(review.getByRole("button", { name: "戻る" })).toHaveAttribute("aria-disabled", "true");
	await expect(review.getByRole("button", { name: "閉じる" })).toBeDisabled();
	await page.keyboard.press("Escape");
	await expect(review).toBeVisible();
	await inspect(page, "review-sending");
	answer();
	await expect(form).toBeHidden();
	await expect(created(page)).toBeVisible();
});

test("高さの低い画面でも、確認画面の操作のボタンがすべて表示される", async ({ page }) => {
	const found = changeable();
	const store = await openStore(page, { ledger: found.state });
	const form = await openForm(page, store, found);
	await form.getByLabel("お名前").fill("久遠寺 透子");
	await form.getByRole("button", { name: "席の移動を確認する" }).click();
	const review = reviewOf(page);
	const { width } = page.viewportSize()!;
	for (const [name, size] of [
		["landscape", { width: 844, height: 390 }],
		["short", { width, height: 420 }],
	] as const) {
		await page.setViewportSize(size);
		for (const label of ["戻る", "席を移して登録する"]) {
			await expect(review.getByRole("button", { name: label })).toBeInViewport({ ratio: 1 });
		}
		// 本文が収まらない場合は、キーボードだけで、Tab で本文に入って最後までスクロールできる
		const isLong = await review.evaluate((panel) =>
			[...panel.children].some((part) => part.scrollHeight > part.clientHeight + 1),
		);
		// 幅の狭い 2 つの大きさでは、必ず収まらない
		if (name === "landscape" || width < 1280) expect(isLong).toBe(true);
		if (isLong) {
			const body = review.getByRole("group", { name: "席の移動の確認" });
			await expect(body).toBeVisible();
			await review.focus();
			for (let count = 0; count < 3 && !(await body.evaluate((area) => area === document.activeElement)); count++) {
				await page.keyboard.press("Tab");
			}
			await expect(body).toBeFocused();
			await page.keyboard.press("End");
		}
		await expect(review.getByText("登録後は、「配席」の変更点に表示します")).toBeInViewport({ ratio: 1 });
		await inspect(page, `review-${name}`);
	}
});

test("ほかの予約の取消で席が空いた場合は、席を移さない登録に切り替える", async ({ page }) => {
	const found = changeable();
	const store = await openStore(page, { ledger: found.state });
	const form = await openForm(page, store, found);
	await form.getByLabel("お名前").fill("久遠寺 透子");
	await form.getByRole("button", { name: "席の移動を確認する" }).click();
	const review = reviewOf(page);
	store.before = () => {
		store.before = null;
		store.apply({ type: "reservation.action", id: found.proposal.moves[0]!.reservationId, action: "cancel" });
	};
	await review.getByRole("button", { name: "席を移して登録する" }).click();
	await expect(review.getByRole("alert")).toContainText("ほかの予約の席を移さずに登録できるようになりました");
	await review.getByRole("button", { name: "予約を登録する" }).click();
	await expect(form).toBeHidden();
	await expect.poll(() => creates(store).length).toBe(2);
	expect(creates(store)[1]).not.toHaveProperty("confirmedMoves");
});

test("通信が切れている間は席の移動を案内せず、お断りの記録も接続の回復後に行う", async ({ page, context, guard }) => {
	guard.allow(NETWORK_NOISE);
	const found = changeable();
	const store = await openStore(page, { ledger: found.state });
	const form = await openForm(page, store, found);
	const time = form.locator("[data-fit]").filter({ hasText: clock(found.minute) });
	await expect(time).toHaveAttribute("data-fit", "move");
	store.isCut = true;
	await context.setOffline(true);
	await expect(page.getByTestId("strip-offline")).toBeVisible({ timeout: 15_000 });
	await expect(time).not.toHaveAttribute("data-fit", "move");
	await expect(form.getByRole("button", { name: "席の移動を確認する" })).toHaveCount(0);
	await expect(form.getByTestId("decline")).toContainText("接続の回復後に操作できます");
});

test("受けられない時刻のご希望を、1 回の操作でお断りとして記録し、取り消せる @smoke", async ({ page, guard }) => {
	const store = await openStore(page);
	const form = await openForm(page, store, { minute: 20 * 60, partySize: 4 });
	await expect(form.getByTestId("seat-result")).toHaveAttribute("data-placed", "false");
	const decline = form.getByTestId("decline");
	const record = decline.getByRole("button", { name: "20:00 4名のお断りを記録する" });
	// 満席の時刻が多い日でも、スクロールせずに押せる
	await expect(record).toBeInViewport({ ratio: 1 });
	await inspect(page, "decline");

	// 近い時刻を案内してから断られても、受けられなかった時刻で記録する
	await form.getByTestId("seat-result").getByRole("button").first().click();
	await expect(form.getByTestId("seat-result")).toHaveAttribute("data-placed", "true");
	await expect(record).toBeInViewport({ ratio: 1 });

	// 記録できなかったときは、再度押せるように残す
	guard.allow(/500|Failed to load resource/);
	store.isDeclinedBroken = true;
	await record.click();
	await expect(decline).toContainText("お断りを記録できませんでした");
	store.isDeclinedBroken = false;

	await record.click();
	await expect(decline).toContainText("20:00 4名のお断りを記録しました");
	await expect(decline).not.toContainText("記録できませんでした");
	await expect(form).toBeVisible();
	expect([...store.declined.values()]).toEqual([
		expect.objectContaining({ date: TODAY, minute: 1200, partySize: 4, source: "staff" }),
	]);
	await inspect(page, "decline-done");
	await decline.getByRole("button", { name: "記録を取り消す" }).click();
	await expect(page.getByTestId("toast").filter({ hasText: "お断りの記録を取り消しました" })).toBeVisible();
	await expectActionsClear(page);
	await expect(record).toBeVisible();
	expect(store.declined.size).toBe(0);
	expect(store.received).toHaveLength(0);
});

test("お断りを記録した後、同じ画面で別の時刻に登録すると、その後に予約できた 1 組として数える（#2303）", async ({
	page,
}) => {
	const store = await openStore(page);
	const form = await openForm(page, store, { minute: 20 * 60, partySize: 4 });
	await form.getByRole("button", { name: "20:00 4名のお断りを記録する" }).click();
	await expect(form.getByTestId("decline")).toContainText("このまま登録します");
	await form.getByTestId("seat-result").getByRole("button").first().click();
	await expect(form.getByTestId("seat-result")).toHaveAttribute("data-placed", "true");
	await form.getByLabel("お名前").fill("久遠寺 透子");
	await form.getByRole("button", { name: "予約を登録する" }).click();
	await expect(form).toBeHidden();
	await expect.poll(() => creates(store).length).toBe(1);
	// 予約とお断りの記録が同じ ID になり、お断りは 1 組のまま «その後に予約» に変わる
	const [record] = store.declinedEntries(TODAY).items;
	expect(record).toMatchObject({ requestId: creates(store)[0]!.id, minute: 1200, isRecovered: true });
	expect(store.declined.size).toBe(1);
});

test("日報からお断りの記録を 1 件ずつ確認し、誤って記録したものを取り消せる（#2303）", async ({ page, guard }) => {
	const store = await openStore(page);
	await page.goto(`${store.root}/reports/day`);
	// 印刷用の紙面にも同じ項目があるため、画面に表示しているほうを確認する
	const figure = page
		.locator("dl > div")
		.filter({ has: page.getByText("満席によるお断り", { exact: true }), visible: true });
	await expect(figure).toContainText("6組");
	await expect(figure).toContainText("ほかに、営業時間外など満席以外の理由によるお断りが 1組あります");
	await figure.getByRole("button", { name: "お断りの記録を確認する" }).click();
	const sheet = page.getByRole("dialog", { name: "お断りの記録" });
	const staff = sheet.getByRole("list", { name: "店舗で記録したお断り" }).getByRole("listitem");
	const automatic = sheet.getByRole("list", { name: /自動的に記録したお断り/ }).getByRole("listitem");
	await expect(staff).toHaveCount(4);
	await expect(automatic).toHaveCount(3);
	await expect(staff.filter({ hasText: "23:00 2名" })).toContainText("日報の件数の対象外");
	// 店舗の記録では受付の経路を確認していないため、電話と断定しない
	await expect(staff.filter({ hasText: "電話" })).toHaveCount(0);
	await expect(automatic.filter({ hasText: "店舗ページ" }).first()).toBeVisible();
	await expect(automatic.getByRole("button")).toHaveCount(0);
	await inspect(page, "declined-records");

	// 取り消した記録は元に戻せないので、対象を示して確認する
	const wrong = staff.filter({ hasText: "19:30 2名" });
	await wrong.getByRole("button", { name: "19:30 2名のお断りの記録を取り消す" }).click();
	const ask = page.getByRole("alertdialog", { name: "19:30 2名のお断りの記録を取り消しますか" });
	await inspect(page, "declined-cancel");
	await ask.getByRole("button", { name: "戻る" }).click();
	await expect(staff).toHaveCount(4);
	await wrong.getByRole("button").click();
	guard.allow(/500|Failed to load resource/);
	store.isDeclinedBroken = true;
	await ask.getByRole("button", { name: "記録を取り消す" }).click();
	await expect(page.getByTestId("toast").filter({ hasText: "取り消せませんでした" })).toBeVisible();
	await expect(staff).toHaveCount(4);
	store.isDeclinedBroken = false;
	await wrong.getByRole("button").click();
	await ask.getByRole("button", { name: "記録を取り消す" }).click();
	await expect(staff).toHaveCount(3);
	// 先の来店日に誤って記録したものも、その日を待たずに確認できる
	await sheet.getByRole("button", { name: "翌日" }).click();
	await expect(sheet).toContainText("この来店日のお断りの記録はありません");
	await sheet.getByRole("button", { name: "閉じる" }).click();
	await expect(figure).toContainText("5組");
});

test("閲覧のみの利用者には、お断りの記録を取り消すボタンを表示しない", async ({ page }) => {
	const store = await openStore(page, { permissions: ["reservation:read", "analytics:read"] });
	await page.goto(`${store.root}/reports/day`);
	await page.getByRole("button", { name: "お断りの記録を確認する" }).click();
	const sheet = page.getByRole("dialog", { name: "お断りの記録" });
	await expect(sheet.getByRole("listitem")).toHaveCount(7);
	await expect(sheet.getByRole("listitem").getByRole("button")).toHaveCount(0);
});

test("前の配席に戻せない予約では、重なる予約を開いて変更できる（#2302）", async ({ page }) => {
	const found = changeable();
	const store = await openStore(page, { ledger: found.state });
	const form = await openForm(page, store, found);
	await form.getByLabel("お名前").fill("久遠寺 透子");
	await form.getByRole("button", { name: "席の移動を確認する" }).click();
	await reviewOf(page).getByRole("button", { name: "席を移して登録する" }).click();
	await expect(form).toBeHidden();
	await page.goto(`${store.root}/seating`);
	const moved = nameOf(found, found.proposal.moves[0]!.reservationId);
	await page.getByRole("button", { name: `${moved} 様 を変更前の配席に戻す` }).click({ timeout: 20_000 });
	const toast = page.getByTestId("toast").filter({ hasText: "変更前の配席に戻せませんでした" });
	await expect(toast).toContainText("久遠寺 透子様");
	await inspect(page, "revert-taken");
	await toast.getByRole("button", { name: "重なる予約を開く" }).click();
	await expect(page).toHaveURL(new RegExp(`/reservations/${creates(store)[0]!.id}`));
});

test("見本の台帳でも、配席の確定・席を移す登録・お断りの記録を試せる", async ({ page }) => {
	await page.goto("/app/demo/seating");
	await page.getByRole("button", { name: "この配席で確定する" }).click({ timeout: 20_000 });
	const ask = page.getByRole("alertdialog");
	if (await ask.isVisible().catch(() => false)) await ask.getByRole("button", { name: "未配席のまま確定する" }).click();
	await expect(page.getByText("確認後に変更された予約はありません")).toBeVisible();

	await page.goto("/app/demo/reservations/new");
	const main = page.getByRole("main");
	let movable = page.locator("[data-fit=move]");
	for (const partySize of [4, 6, 2]) {
		await main.getByRole("button", { name: `${partySize}名`, exact: true }).click();
		await expect(page.getByTestId("seat-result")).toBeVisible();
		movable = page.locator("[data-fit=move]");
		if (
			await movable
				.first()
				.waitFor({ timeout: 3_000 })
				.then(() => true)
				.catch(() => false)
		)
			break;
	}
	await movable.first().click();
	await page.getByLabel("お名前").fill("久遠寺 透子");
	await shoot(page, "demo-form");
	await main.getByRole("button", { name: "席の移動を確認する" }).click();
	const review = reviewOf(page);
	await shoot(page, "demo-review");
	await review.getByRole("button", { name: "席を移して登録する" }).click();
	await expect(page).toHaveURL(/\/ledger\?date=.*&r=/);
	await expect(page.getByTestId("toast").filter({ hasText: "久遠寺 透子" })).toBeVisible();

	await page.goto("/app/demo/reservations/new");
	await main.getByRole("button", { name: "6名", exact: true }).click();
	await page.locator("[data-fit=full]").first().click();
	await page.getByRole("button", { name: /6名のお断りを記録する$/ }).click();
	const decline = page.getByTestId("decline");
	await expect(decline).toContainText("6名のお断りを記録しました");
	await decline.getByRole("button", { name: "記録を取り消す" }).click();
	await expect(page.getByTestId("toast").filter({ hasText: "お断りの記録を取り消しました" })).toBeVisible();
	await expectActionsClear(page);
});

test("日報と予約の分析に、お断りした組数と席を移して受けた予約の件数を示す", async ({ page }) => {
	const store = await openStore(page);
	await page.goto(`${store.root}/reports/day`);
	const figure = (label: string) =>
		page.locator("dl > div").filter({ has: page.getByText(label, { exact: true }), visible: true });
	await expect(figure("満席によるお断り")).toContainText("6組");
	await expect(figure("席を移して受けた予約")).toContainText("4組");
	await expect(figure("席を移して受けた予約")).toContainText("このうち 1組は、配席の確定後にスタッフが確認して");
	await inspect(page, "day-report");
	// 項目を足しても、A4 用紙 1 枚に収まる
	await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
	const paper = await page.pdf({
		preferCSSPageSize: true,
		...(isShooting ? { path: `shots/moves/${test.info().project.name}-day-report.pdf` } : {}),
	});
	expect(paper.toString("latin1").match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
	await page.evaluate(() => dispatchEvent(new Event("afterprint")));

	await page.goto(`${store.root}/analytics/reservations`);
	const declined = page.getByTestId("trend-declined");
	const moved = page.getByTestId("trend-moved");
	await expect(declined).toContainText("前期間");
	await expect(moved).toContainText("24組");
	await expect(moved).toContainText("前期間");
	await expect(moved).toContainText("このうち 7組は");
	await moved.scrollIntoViewIfNeeded();
	const plot = declined.getByRole("group", { name: /の推移/ });
	await expect(plot).toHaveAccessibleName(/満席によるお断りの推移。合計は \d+組。/);
	await plot.focus();
	await page.keyboard.press("ArrowRight");
	await expect(declined.getByText(/^\d+月\d+日/).first()).toBeVisible();
	await inspect(page, "analytics-trend");

	// 期間を変えると、その期間の推移を読み直す
	const asked = page.waitForRequest((request) => {
		const url = new URL(request.url());
		const [from, to] = [url.searchParams.get("from"), url.searchParams.get("to")];
		return url.pathname.endsWith("/analytics/reservations") && !!from && !!to && daysIn({ from, to }) === 91;
	});
	await page.getByRole("button", { name: /直近4週間/ }).click();
	await page.getByRole("button", { name: /直近13週間/ }).click();
	await asked;
	await expect(plot).toBeVisible();
});
