import type { Locator, Page } from "@playwright/test";
import type { Mutation } from "@shared/contracts/ledger";
import { daysIn } from "@shared/domain/analytics";
import { expectAccessible, expectTidy } from "../support/checks";
import { Ledger } from "../support/ledger";
import { after, movableLedger, namesOf, slotAt, type Movable } from "../support/moves";
import { openStore, type FakeStore } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";

/** #2302 席割りの確定後に、席を移して受ける予約と、#2303 お断りの記録 */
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
async function openForm(page: Page, store: FakeStore, { minute, partySize }: Movable): Promise<Locator> {
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	const isPhone = page.viewportSize()!.width < 768;
	await page
		.getByRole(isPhone ? "link" : "button", { name: "予約を登録する" })
		.first()
		.click();
	const form = page.getByRole("dialog", { name: "予約を登録する" });
	await form.getByRole("button", { name: `${partySize}名`, exact: true }).click();
	await form.getByRole("button", { name: new RegExp(`^${clock(minute)} `) }).click();
	return form;
}
const reviewOf = (page: Page) => page.getByRole("dialog", { name: "席の移動の確認" });
const rowsIn = (area: Locator) => area.getByTestId("moves").locator("tbody tr");

test("席を移せば入る時刻を区別して示し、移す予約と前後の卓を確認した場合だけ登録する @smoke", async ({ page }) => {
	const found = changeable();
	const store = await openStore(page, { ledger: found.state });
	const form = await openForm(page, store, found);
	const time = form.getByRole("button", { name: `${clock(found.minute)} 席の移動が必要`, exact: true });
	await expect(time).toHaveAttribute("aria-pressed", "true");
	const table = namesOf(found.state, found.proposal.tableIds);
	const result = form.getByTestId("seat-result");
	await expect(result).toContainText(`${table} に入ります（席の移動が必要）`);
	await expect(rowsIn(result)).toHaveCount(found.proposal.moves.length);
	await form.getByLabel("お名前").fill("久遠寺 透子");
	await inspect(page, "form");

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

	// 移した予約は、席割りの確認の変更点に出て、印刷し直せる
	await page.goto(`${store.root}/seating`);
	const changes = page.getByTestId("seating-changes").getByRole("listitem");
	const moved = changes.filter({ hasText: nameOf(found, move.reservationId) });
	await expect(moved).toBeVisible({ timeout: 20_000 });
	await expect(moved).toContainText("席を空けるためスタッフが移動");
	await expect(page.getByRole("link", { name: "予約一覧を印刷する" })).toBeVisible();
	await expect(changes.filter({ hasText: "久遠寺 透子" })).toBeVisible();
	await moved.scrollIntoViewIfNeeded();
	await inspect(page, "changes");
});

test("確認した後に席割りが変わっていたら、新しい案を示し、確認し直してから登録する", async ({ page }) => {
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
	await expect(review.getByRole("alert")).toContainText("席割りが変わったため、移す予約を更新しました");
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
	await expect(form.getByRole("button", { name: "お断りとして記録する" })).toBeEnabled();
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
	const time = form.getByRole("button", { name: new RegExp(`^${clock(found.minute)} `) });
	await expect(time).toHaveAttribute("data-fit", "move");
	store.isCut = true;
	await context.setOffline(true);
	await expect(page.getByTestId("strip-offline")).toBeVisible({ timeout: 15_000 });
	await expect(time).not.toHaveAttribute("data-fit", "move");
	await expect(form.getByRole("button", { name: "席の移動を確認する" })).toHaveCount(0);
	await expect(form.getByTestId("decline")).toContainText("接続の回復後に記録できます");
});

test("受けられない時刻のご希望を、1 回の操作でお断りとして記録し、直後に取り消せる @smoke", async ({ page, guard }) => {
	const store = await openStore(page);
	const wish = { minute: 20 * 60, partySize: 4 } as Movable;
	const form = await openForm(page, store, wish);
	await expect(form.getByTestId("seat-result")).toHaveAttribute("data-placed", "false");
	const decline = form.getByTestId("decline");
	await expect(decline).toContainText("20:00 4名のご希望に沿えない場合");
	await inspect(page, "decline");

	// 近い時刻を案内してから断られても、最初のご希望の時刻で記録する
	await form.getByTestId("seat-result").getByRole("button").first().click();
	await expect(form.getByTestId("seat-result")).toHaveAttribute("data-placed", "true");
	await expect(decline).toContainText("20:00 4名のご希望に沿えない場合");

	// 記録できなかったときは、画面を閉じずに伝える
	guard.allow(/500|Failed to load resource/);
	store.isDeclinedBroken = true;
	await decline.getByRole("button", { name: "お断りとして記録する" }).click();
	await expect(page.getByTestId("toast").filter({ hasText: "お断りを記録できませんでした" })).toBeVisible();
	await expect(form).toBeVisible();
	store.isDeclinedBroken = false;

	await decline.getByRole("button", { name: "お断りとして記録する" }).click();
	await expect(form).toBeHidden();
	const toast = page.getByTestId("toast").filter({ hasText: "20:00 4名のお断りを記録しました" });
	await expect(toast).toBeVisible();
	expect([...store.declined.values()]).toEqual([
		expect.objectContaining({ date: "2026-12-24", minute: 1200, partySize: 4, source: "phone" }),
	]);
	await inspect(page, "decline-done");
	await toast.getByRole("button", { name: "元に戻す" }).click();
	await expect(page.getByTestId("toast").filter({ hasText: "お断りの記録を取り消しました" })).toBeVisible();
	expect(store.declined.size).toBe(0);
	expect(store.received).toHaveLength(0);
});

test("見本の台帳でも、席割りの確定・席を移す登録・お断りの記録を試せる", async ({ page }) => {
	await page.goto("/app/demo/seating");
	await page.getByRole("button", { name: "この席割りで締める" }).click({ timeout: 20_000 });
	const ask = page.getByRole("alertdialog");
	if (await ask.isVisible().catch(() => false)) await ask.getByRole("button", { name: "残したまま締める" }).click();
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
	await page.getByRole("button", { name: "お断りとして記録する" }).click();
	await expect(page).toHaveURL(/\/ledger\?date=/);
	const toast = page.getByTestId("toast").filter({ hasText: "6名のお断りを記録しました" });
	await toast.getByRole("button", { name: "元に戻す" }).click();
	await expect(page.getByTestId("toast").filter({ hasText: "お断りの記録を取り消しました" })).toBeVisible();
});

test("日報と予約の分析に、お断りした組数と席を移して受けた予約の件数を示す", async ({ page }) => {
	const store = await openStore(page);
	await page.goto(`${store.root}/reports/day`);
	const figure = (label: string) => page.locator("dl > div").filter({ has: page.getByText(label, { exact: true }) });
	await expect(figure("満席によるお断り")).toContainText("6組");
	await expect(figure("席を移して受けた予約")).toContainText("4組");
	await expect(figure("席を移して受けた予約")).toContainText("このうち 1組は、席割りの確定後にスタッフが確認して");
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
	await expect(moved).toContainText("24組");
	await expect(moved).toContainText("前の期間より");
	await expect(moved).toContainText("このうち 7組は");
	await moved.scrollIntoViewIfNeeded();
	const plot = declined.getByRole("img");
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
	await page.getByRole("radio", { name: "直近 13 週間" }).click();
	await asked;
	await expect(plot).toBeVisible();
});
