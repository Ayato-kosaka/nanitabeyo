import type { Page } from "@playwright/test";
import { openGuests } from "../support/guests";
import { Ledger } from "../support/ledger";
import { openStore } from "../support/store";
import { expect, NETWORK_NOISE, test, TODAY } from "../support/test";

const GUEST = { name: "御手洗 由紀子", phone: "090-0000-7716" };

/** 入れる → 動かす → お通しする → 帰す。通信が無い間も、ふだんと同じように押せること */
async function serveGuest(ledger: Ledger) {
	await ledger.create(GUEST);
	const to = await ledger.emptyTable();
	await ledger.changeTable(GUEST.name, to);
	await expect.poll(() => ledger.tableOf(GUEST.name)).toBe(to);
	await ledger.press(GUEST.name, "お通しする");
	await expect(ledger.card(GUEST.name)).toHaveAttribute("data-status", "seated");
	await ledger.press(GUEST.name, "退店");
	await expect(ledger.card(GUEST.name)).toHaveAttribute("data-status", "left");
	await ledger.closePanel();
	return to;
}

test("お試しの店で、通信を切って一回りして、戻すと全部送られる @smoke", async ({ page, context, guard }) => {
	guard.allow(NETWORK_NOISE);
	const ledger = new Ledger(page);
	await ledger.open();
	await ledger.makeRoom(2);
	await context.setOffline(true);
	const table = await serveGuest(ledger);
	await expect(page.getByTestId("strip-offline")).toBeVisible({ timeout: 10_000 });
	await expect(ledger.pending).toHaveText("未送信 4 件");

	await context.setOffline(false);
	await expect(page.getByTestId("strip-offline")).toBeHidden({ timeout: 15_000 });
	await expect(ledger.toast("4 件を送信しました")).toBeVisible();
	await page.reload();
	await expect(ledger.card(GUEST.name)).toHaveAttribute("data-status", "left");
	expect(await ledger.tableOf(GUEST.name)).toBe(table);
});

test("本物の店でも、通信が切れている間の操作が、押した順のまま 1 回ずつ届く", async ({ page, guard }) => {
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page);
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	store.isCut = true;
	await serveGuest(ledger);
	// 切れたまま開き直しても、送っていない操作は端末に残っている
	await page.reload();
	await expect(ledger.card(GUEST.name)).toHaveAttribute("data-status", "left", { timeout: 20_000 });
	await expect(ledger.pending).toHaveText("未送信 4 件", { timeout: 10_000 });
	expect(store.received).toEqual([]);

	store.isCut = false;
	await page.getByRole("button", { name: "接続を確認する" }).click();
	await expect(page.getByTestId("strip-offline")).toBeHidden({ timeout: 15_000 });
	expect(store.received.map(({ command }) => command.type)).toEqual([
		"reservation.create",
		"seating.assign",
		"reservation.action",
		"reservation.action",
	]);
	expect(store.received.map(({ deviceSeq }) => deviceSeq)).toEqual([1, 2, 3, 4]);
});

test("切れている間に卓が埋まっていたら、送れなかった操作として人に聞く", async ({ page, guard }, { project }) => {
	test.skip(project.name === "phone", "窓の中身は同じなので、広い画面で見る");
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page);
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	await ledger.create(GUEST);
	await expect.poll(() => store.received.length).toBe(1);

	store.isCut = true;
	const table = await ledger.emptyTable();
	await ledger.changeTable(GUEST.name, table);
	// 別の端末が、同じ卓を先に «使わない» にしていた
	const tableId = Object.values(store.state.tables).find((item) => item.name === table)!.id;
	const guest = Object.values(store.state.reservations).find((row) => row.guestName === GUEST.name)!;
	const taken = store.apply({
		type: "block.add",
		blocks: [{ id: crypto.randomUUID(), tableId, startMs: guest.startMs, endMs: guest.startMs + 90 * 60_000 }],
	});
	expect(taken.outcome).toBe("applied");

	store.isCut = false;
	await page.getByRole("button", { name: "内容を確認する" }).first().click();
	const list = page.getByRole("dialog", { name: "送信できなかった操作" });
	await expect(list).toContainText(GUEST.name);
	await list.getByRole("button", { name: "削除する" }).click();
	await expect(list).toBeHidden();
	await expect.poll(() => ledger.tableOf(GUEST.name)).not.toBe(table);
});

test.describe("画面のファイルを端末に置いているとき", () => {
	test.use({ serviceWorkers: "allow" });
	test("切れたまま開き直しても台帳が出る @smoke", async ({ page, context, guard }) => {
		guard.allow(NETWORK_NOISE);
		const ledger = new Ledger(page);
		await ledger.open();
		await page.evaluate(async () => {
			await navigator.serviceWorker.ready;
			if (!navigator.serviceWorker.controller) {
				await new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve));
			}
		});
		await context.setOffline(true);
		await page.goto(`/app/demo/ledger?date=${TODAY}`);
		await expect(ledger.timeline).toBeVisible({ timeout: 20_000 });
		await ledger.create(GUEST);
		await context.setOffline(false);
	});
});

const savedLedgers = (page: Page) =>
	page.evaluate(async () =>
		(await indexedDB.databases()).map(({ name }) => name).filter((name) => name?.startsWith("nb-ledger:")),
	);
test("管理者がログインを止めると、端末に保存した台帳を消してログイン画面へ戻る", async ({ page, guard }) => {
	guard.allow(/401 \(Unauthorized\)/);
	const store = await openStore(page);
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	await expect.poll(() => savedLedgers(page)).toHaveLength(1);
	store.isRevoked = true;
	await expect(page.getByText("この端末のログインは停止されました")).toBeVisible({ timeout: 20_000 });
	await expect.poll(() => savedLedgers(page)).toEqual([]);
});

test("店の担当から外れると、ログインしたまま、その店の台帳だけが端末から消える", async ({ page, guard }) => {
	guard.allow(/404 \(Not Found\)/);
	const store = await openStore(page);
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	await expect.poll(() => savedLedgers(page)).toHaveLength(1);
	store.isLost = true;
	await expect(page.getByText("ページが見つかりません")).toBeVisible({ timeout: 20_000 });
	await expect.poll(() => savedLedgers(page)).toEqual([]);
});

test("通信が切れて画面を使えない間も、入力途中の内容は残り、つながると続きから入力できる", async ({
	page,
	context,
	guard,
}) => {
	guard.allow(NETWORK_NOISE);
	const { store } = await openGuests(page, { kind: "many" });
	await page.goto(`${store.root}/guests`);
	await page.getByRole("button", { name: "顧客を追加する", exact: true }).click();
	const name = page.getByLabel("お名前");
	await name.fill("見本 太郎");

	store.isCut = true;
	await context.setOffline(true);
	await expect(page.getByText("オフラインでは利用できません")).toBeAttached({ timeout: 20_000 });
	await expect(name).toHaveValue("見本 太郎");
	await name.pressSequentially("さん");

	store.isCut = false;
	await context.setOffline(false);
	await expect(page.getByText("オフラインでは利用できません")).toHaveCount(0, { timeout: 20_000 });
	await expect(name).toHaveValue("見本 太郎さん");
});
