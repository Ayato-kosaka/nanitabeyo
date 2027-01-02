import type { Page } from "@playwright/test";
import type { InboxList } from "@shared/contracts/inbox";
import type { InboxKind } from "@shared/domain/ledger/types";
import { entriesFromLedger } from "../../app-business/app/features/inbox/sections";
import { openGuests } from "../support/guests";
import { Ledger } from "../support/ledger";
import { openStore } from "../support/store";
import { expect, NETWORK_NOISE, test, TODAY } from "../support/test";

const GUEST = { name: "御手洗 由紀子", phone: "090-0000-7716" };

/** 入れる → 動かす → 着席 → 退店。通信が無い間も、ふだんと同じように押せること */
async function serveGuest(ledger: Ledger) {
	await ledger.create(GUEST);
	const to = await ledger.emptyTable(GUEST.name);
	await ledger.changeTable(GUEST.name, to);
	await expect.poll(() => ledger.tableOf(GUEST.name)).toBe(to);
	await ledger.press(GUEST.name, "着席する");
	await expect(ledger.card(GUEST.name)).toHaveAttribute("data-status", "seated");
	await ledger.press(GUEST.name, "退店する");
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
	await expect(ledger.pending).toHaveText("未送信 4件");

	await context.setOffline(false);
	await expect(page.getByTestId("strip-offline")).toBeHidden({ timeout: 15_000 });
	await expect(ledger.toast("4件を送信しました")).toBeVisible();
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
	await expect(ledger.pending).toHaveText("未送信 4件", { timeout: 10_000 });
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
	const table = await ledger.emptyTable(GUEST.name);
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

test("切断中の来店・ウォークイン・電話予約が復帰後にすべて届き、重なった 1 組のみ移動先を確認する", async ({
	page,
	guard,
}, { project }) => {
	test.skip(project.name === "phone", "内容は同じため、幅の広い画面で確認する");
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page, { ledger: "one" });
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	const guestOf = (name: string) => Object.values(store.state.reservations).find((row) => row.guestName === name);
	const [booked] = Object.values(store.state.reservations);

	store.isCut = true;
	// 予約のお客様が来店した
	await ledger.press(booked!.guestName!, "着席する");
	await ledger.closePanel();
	// ウォークインのお客様を案内した
	await page.getByRole("button", { name: "その他の操作" }).click();
	await page.getByRole("menuitem", { name: "ウォークインを登録する" }).click();
	const sheet = page.getByRole("dialog", { name: "ウォークインの登録" });
	await sheet.getByLabel("お名前").fill("見本 三郎");
	await sheet.getByRole("button", { name: /に着席$/ }).click();
	await expect(sheet).toBeHidden();
	const walkInTable = await ledger.tableOf("見本 三郎");
	// 電話で予約を受けた
	await ledger.create(GUEST);
	const phoneTable = await ledger.tableOf(GUEST.name);
	await expect(ledger.pending).toHaveText("未送信 3件");

	// 同じ時刻に、別の端末が電話予約と同じ卓を使用不可にした
	const tableId = Object.values(store.state.tables).find((item) => item.name === phoneTable)!.id;
	const startMs = Math.floor(store.nowMs() / 60_000) * 60_000;
	expect(
		store.apply({
			type: "block.add",
			blocks: [{ id: crypto.randomUUID(), tableId, startMs: startMs + 60_000, endMs: startMs + 4 * 3_600_000 }],
		}).outcome,
	).toBe("applied");

	store.elapse(60_000);
	store.isCut = false;
	await page.getByRole("button", { name: "接続を確認する" }).click();
	await expect(page.getByTestId("strip-offline")).toBeHidden({ timeout: 15_000 });
	expect(store.received.map(({ command }) => command.type)).toEqual([
		"reservation.action",
		"walk_in.seat",
		"reservation.create",
	]);
	// 目の前にいるお客様は、操作したときの卓のまま届く
	expect(guestOf(booked!.guestName!)?.status).toBe("seated");
	expect(await ledger.tableOf("見本 三郎")).toBe(walkInTable);
	// 電話の予約は失われず、別の卓に割り当てたことを知らせる
	await page.getByTestId("returned-strip").getByRole("button", { name: "確認する" }).click();
	const list = page.getByRole("dialog", { name: "接続の回復後に変更された予約" });
	await expect(list).toContainText(GUEST.name);
	await list.getByRole("button", { name: "すべて確認しました" }).click();
	await expect(page.getByTestId("returned-strip")).toBeHidden();
	await expect.poll(() => ledger.tableOf(GUEST.name)).not.toBe(phoneTable);
	expect(guestOf(GUEST.name)?.status).toBe("confirmed");
});

test("切断中に受けた予約の席を確保できないときは、近い時刻の空席に変更して解決する", async ({ page, guard }, {
	project,
}) => {
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page, { ledger: "empty" });
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	const rowOf = () => Object.values(store.state.reservations).find((row) => row.guestName === GUEST.name);
	store.isCut = true;
	await ledger.create(GUEST);
	await expect(ledger.pending).toHaveText("未送信 1件");

	// 切断中に、別の端末がすべての卓を 21:30 まで使用不可にした
	const startMs = Math.floor(store.nowMs() / 60_000) * 60_000;
	const endMs = Date.parse(`${TODAY}T21:30:00+09:00`);
	const blocks = Object.keys(store.state.tables).map((tableId) => ({
		id: crypto.randomUUID(),
		tableId,
		startMs,
		endMs,
	}));
	expect(store.apply({ type: "block.add", blocks }).outcome).toBe("applied");

	store.elapse(60_000);
	store.isCut = false;
	await page.getByRole("button", { name: "接続を確認する" }).click();
	const strip = page.getByTestId("returned-strip");
	await expect(strip).toContainText("配席できなかった予約が 1件 あります", { timeout: 15_000 });
	await strip.getByRole("button", { name: "確認する" }).click();
	const list = page.getByRole("dialog", { name: "接続の回復後に変更された予約" });
	await expect(list).toContainText(GUEST.name);
	if (process.env.SHOTS) await page.screenshot({ path: `shots/returned/${project.name}-lost.png` });
	await list.getByRole("button", { name: "21:30 に空席があります" }).click();
	await expect(strip).toBeHidden();
	await expect.poll(() => rowOf()?.startMs).toBe(endMs);
	expect(store.state.seats[rowOf()!.id]?.length).toBeGreaterThan(0);
});

test("30 秒未満の切断で席を確保できなかった予約は、折り返しの連絡に必要な内容とともに端末に残る", async ({
	page,
	guard,
}) => {
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page, { ledger: "empty" });
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	store.isCut = true;
	await ledger.create(GUEST);
	const startMs = Math.floor(store.nowMs() / 60_000) * 60_000;
	const blocks = Object.keys(store.state.tables).map((tableId) => ({
		id: crypto.randomUUID(),
		tableId,
		startMs,
		endMs: Date.parse(`${TODAY}T21:30:00+09:00`),
	}));
	expect(store.apply({ type: "block.add", blocks }).outcome).toBe("applied");
	store.isCut = false;

	const open = page.getByRole("button", { name: "内容を確認する" }).first();
	await expect(open).toBeVisible({ timeout: 15_000 });
	const [sent] = store.received.flatMap(({ command }) => (command.type === "reservation.create" ? [command] : []));
	const time = new Date(sent!.startMs + 9 * 3_600_000).toISOString().slice(11, 16);
	// 画面を開き直しても、確認が済むまで残る
	for (const isReopened of [false, true]) {
		if (isReopened) await page.reload();
		await open.click();
		const list = page.getByRole("dialog", { name: "送信できなかった操作" });
		await expect(list).toContainText(`${GUEST.name} 2名の予約を登録する`);
		await expect(list).toContainText(`来店日時: 12/24（木） ${time}`);
		await expect(list.getByRole("link", { name: `電話する ${GUEST.phone}` })).toBeVisible();
	}
	if (process.env.SHOTS) await page.screenshot({ path: `shots/returned/${test.info().project.name}-rejected.png` });
});

test("切断中に折り返し連絡として受けた予約は、席が決まった後も受付管理に残り、連絡を記録すると対応済みになる", async ({
	page,
	context,
	guard,
}, { project }) => {
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page, { ledger: "empty" });
	await page.route(/\/inbox(\?|$)/, async (route) => {
		if (route.request().method() !== "GET" || !route.request().url().includes("/v1/")) return route.fallback();
		const params = new URL(route.request().url()).searchParams;
		const kinds = params.get("kind")?.split(",") as InboxKind[] | undefined;
		const status = (params.get("status") ?? "open") as "open" | "done";
		const items = entriesFromLedger(store.state, status, kinds ?? null);
		const data = { items, nextCursor: null, openCounts: {} } satisfies InboxList;
		await route.fulfill({ json: { success: true, data } });
	});
	// 空席は 1 卓だけ
	const [, ...others] = Object.values(store.state.tables);
	const blocks = others.map((table) => ({
		id: crypto.randomUUID(),
		tableId: table.id,
		startMs: Date.parse(`${TODAY}T17:00:00+09:00`),
		endMs: Date.parse(`${TODAY}T23:30:00+09:00`),
	}));
	expect(store.apply({ type: "block.add", blocks }).outcome).toBe("applied");
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	store.isCut = true;
	await context.setOffline(true);
	await expect(page.getByTestId("strip-offline")).toBeVisible({ timeout: 15_000 });
	const add =
		project.name === "phone"
			? page.getByRole("link", { name: "予約登録" })
			: page.getByRole("button", { name: "予約を登録する" });
	await add.first().click();
	const form = page.getByRole("dialog", { name: "予約の登録" });
	await expect(form.getByTestId("seat-result")).toContainText("折り返しの電話が必要です");
	await form.getByLabel("お名前").fill(GUEST.name);
	await form.getByLabel(/^電話番号/).fill(GUEST.phone);
	await form.getByRole("button", { name: "折り返し連絡として登録する" }).click();
	await expect(form).toBeHidden();

	store.isCut = false;
	await context.setOffline(false);
	await expect(page.getByTestId("strip-offline")).toBeHidden({ timeout: 30_000 });
	const row = Object.values(store.state.reservations).find((one) => one.guestName === GUEST.name)!;
	expect(store.state.seats[row.id]).toHaveLength(1);

	await page.goto(`${store.root}/inbox`);
	const item = page.getByRole("listitem").filter({ hasText: GUEST.name });
	await expect(item).toContainText("折り返しの連絡をお約束した予約です。席を確認し、お客様へ電話で連絡してください。");
	await expect(item).toContainText("電話での連絡");
	await expect(item.getByRole("button", { name: "電話する" })).toBeVisible();
	if (process.env.SHOTS) await page.screenshot({ path: `shots/returned/${project.name}-callback.png` });
	await item.getByRole("button", { name: "連絡済みにする" }).click();
	await expect(ledger.toast("お客様への連絡を記録しました")).toBeVisible();
	await expect(item).toBeHidden();
	await expect.poll(() => Object.values(store.state.inbox).map(({ status }) => status)).toEqual(["done"]);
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
	// ログアウトは、ログインの提供元にも通知する
	guard.allow(/よそへの通信: https:\/\/pr-check\.supabase\.co/);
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
	await page.getByRole("button", { name: "顧客を登録する", exact: true }).click();
	const name = page.getByRole("dialog").getByLabel("お名前");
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
