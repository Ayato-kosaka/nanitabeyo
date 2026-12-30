import type { Page } from "@playwright/test";
import type { WaitlistEntry } from "@shared/domain/ledger/types";
import { BUSINESS_PERMISSIONS } from "@shared/domain/permissions";
import { Ledger } from "../support/ledger";
import { ledgerOf, openStore, type FakeStore } from "../support/store";
import { expect, NETWORK_NOISE, test, TODAY } from "../support/test";

/** 台帳の右上「その他の操作」から開く機能と、開店前・営業中に使う画面の一連の操作 */
const tool = async (page: Page, name: string) => {
	await page.getByRole("button", { name: "その他の操作" }).click();
	await page.getByRole("menuitem", { name }).click();
};
const types = (store: FakeStore) => store.received.map(({ command }) => command.type);
const rowsOf = (store: FakeStore) => Object.values(store.state.reservations);

test("ウォークインを空いている卓へ案内すると、来店中として台帳に表示する @smoke", async ({ page }) => {
	const store = await openStore(page, { ledger: "one" });
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	await tool(page, "ウォークインを登録する");
	const sheet = page.getByRole("dialog", { name: "ウォークインの登録" });
	await sheet.getByRole("button", { name: "4名", exact: true }).click();
	await sheet.getByLabel("お名前").fill("見本 三郎");
	await sheet.getByRole("button", { name: /に着席$/ }).click();
	await expect(sheet).toBeHidden();
	await expect(ledger.card("見本 三郎")).toHaveAttribute("data-status", "seated");
	await expect.poll(() => types(store)).toEqual(["walk_in.seat"]);
});

test("満席のときは順番待ちに登録し、呼び出してから卓へ案内する", async ({ page }) => {
	const store = await openStore(page, { ledger: "one" });
	await page.goto(`${store.root}/waitlist?tab=walk_in&add=2`);
	const form = page.getByRole("dialog", { name: "順番待ちの登録" });
	await form.getByLabel("お名前").fill("見本 四郎");
	await form.getByLabel(/^電話番号/).fill("090-0000-4444");
	await form.getByRole("button", { name: "登録する", exact: true }).click();
	const row = page.getByTestId("waitlist-row").filter({ hasText: "見本 四郎" });
	await expect(row).toContainText("1番");
	await row.getByRole("button", { name: "呼び出す" }).click();
	await expect(row).toContainText("呼び出し済み");
	// メールアドレスの登録が無いお客様には通知を送信しないため、電話での連絡を案内する
	await expect(row).toContainText("メールアドレスの登録がありません。店頭かお電話でお呼びください。");
	await expect(row.getByRole("button", { name: "電話する" })).toBeVisible();
	await row.getByRole("button", { name: "着席する" }).click();
	await page
		.getByRole("dialog", { name: /1番 見本 四郎 様の着席の登録/ })
		.getByRole("button", { name: /に着席$/ })
		.click();
	await expect(page.getByText("店頭の順番待ちはありません")).toBeVisible();
	await page.getByText("終了した受付（1件）").click();
	await expect(page.getByText("着席済み")).toBeVisible();
	await expect.poll(() => types(store)).toEqual(["waitlist.add", "waitlist.notify", "walk_in.seat"]);
	expect(rowsOf(store).find((item) => item.guestName === "見本 四郎")?.status).toBe("seated");
});

test("順番待ちの呼び出し: 連絡先を閲覧する権限が無い担当者にも、お客様ごとの連絡の方法を表示する（#2267）", async ({
	page,
}) => {
	const permissions = BUSINESS_PERMISSIONS.filter((permission) => permission !== "guest:read_contact");
	const store = await openStore(page, { ledger: "one", permissions });
	const nowMs = store.nowMs();
	// API は、アドレスを伏せて、登録の有無だけを返す
	const entryOf = (ticketNo: number, guestName: string, hasEmail: boolean): WaitlistEntry => ({
		id: `wait-${ticketNo}`,
		kind: "walk_in",
		serviceDate: TODAY,
		partySize: 2,
		desiredFromMs: null,
		desiredToMs: null,
		guestId: null,
		guestName,
		guestPhoneE164: null,
		guestEmail: null,
		hasEmail,
		guestLanguage: "ja",
		seatTypeId: null,
		courseId: null,
		ticketNo,
		status: "waiting",
		notifiedMs: null,
		offerExpiresMs: null,
		reservationId: null,
		createdMs: nowMs - 60_000 * (10 - ticketNo),
	});
	const [byEmail, byVoice] = [entryOf(1, "見本 花子", true), entryOf(2, "見本 四郎", false)];
	store.state = { ...store.state, waitlist: { [byEmail.id]: byEmail, [byVoice.id]: byVoice } };
	await page.goto(`${store.root}/waitlist?tab=walk_in`);
	const rowOf = (name: string) => page.getByTestId("waitlist-row").filter({ hasText: name });
	await rowOf("見本 花子").getByRole("button", { name: "呼び出す" }).click();
	await expect(page.getByText("1番 見本 花子 様を呼び出しました。メールでも通知します。")).toBeVisible();
	await expect(rowOf("見本 花子")).toContainText("メールでも通知します。");
	await rowOf("見本 四郎").getByRole("button", { name: "呼び出す" }).click();
	await expect(page.getByText("2番 見本 四郎 様を呼び出しました。店頭かお電話でお呼びください。")).toBeVisible();
	await expect(rowOf("見本 四郎")).toContainText("メールアドレスの登録がありません。店頭かお電話でお呼びください。");
});

test("キャンセル待ちの案内: 電話が必要と登録されたお客様にだけ、電話での連絡を案内する（#2267）", async ({ page }) => {
	const store = await openStore(page, { ledger: "one" });
	const nowMs = store.nowMs();
	const entryOf = (id: string, guestName: string): WaitlistEntry => ({
		id,
		kind: "cancellation",
		serviceDate: TODAY,
		partySize: 2,
		desiredFromMs: nowMs + 3_600_000,
		desiredToMs: nowMs + 7_200_000,
		guestId: null,
		guestName,
		guestPhoneE164: "+819000005555",
		guestEmail: null,
		guestLanguage: "ja",
		seatTypeId: null,
		courseId: null,
		ticketNo: null,
		status: "notified",
		notifiedMs: nowMs,
		offerExpiresMs: nowMs + 1_800_000,
		reservationId: null,
		createdMs: nowMs - 60_000,
	});
	const [inApp, byPhone] = [entryOf("wait-app", "見本 花子"), entryOf("wait-phone", "見本 次郎")];
	store.state = {
		...store.state,
		waitlist: { [inApp.id]: inApp, [byPhone.id]: byPhone },
		inbox: {
			call: {
				id: "call",
				kind: "delivery_failed",
				reservationId: null,
				payload: {
					code: "call_guest",
					messageKind: "waitlist_open",
					reason: "no_contact",
					waitlistIds: [byPhone.id],
				},
				status: "open",
				handledBy: null,
				handledName: null,
				handledMs: null,
				createdMs: nowMs,
			},
		},
	};
	await page.goto(`${store.root}/waitlist?tab=cancellation`);
	const rowOf = (name: string) => page.getByTestId("waitlist-row").filter({ hasText: name });
	await expect(rowOf("見本 次郎")).toContainText("お電話でご連絡ください。");
	await expect(rowOf("見本 次郎").getByRole("button", { name: "電話する" })).toBeVisible();
	await expect(rowOf("見本 花子")).toBeVisible();
	await expect(rowOf("見本 花子")).not.toContainText("お電話でご連絡ください。");
});

test("重要な申し送りは確認済みにするまで台帳の上部に表示し、切断中の登録は接続の回復後に届く", async ({
	page,
	guard,
}) => {
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page);
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	const strip = page.getByTestId("notes-strip");
	await expect(strip).toContainText("えび・かにアレルギー");
	await strip.getByRole("button", { name: "確認済みにする" }).click();
	await expect(strip).toBeHidden();
	await expect.poll(() => store.daily.notes.every((note) => note.isReadByMe)).toBe(true);

	await tool(page, "連絡事項");
	await expect(page.getByTestId("note")).toHaveCount(2);
	store.isCut = true;
	await page.getByRole("button", { name: "連絡事項を登録する" }).click();
	const form = page.getByRole("dialog", { name: "連絡事項の登録" });
	await form.getByLabel("内容").fill("個室B のエアコンは 22 時に停止してください");
	await form.getByRole("button", { name: "登録する" }).click();
	await expect(form).toBeHidden();
	const note = page.getByTestId("note").filter({ hasText: "個室B" });
	await expect(note).toContainText("未送信");
	expect(store.daily.notes).toHaveLength(2);

	store.isCut = false;
	await expect(note).not.toContainText("未送信", { timeout: 40_000 });
	expect(store.daily.notes.map((item) => item.body)).toContain("個室B のエアコンは 22 時に停止してください");
});

test("ネット受付を時間帯で停止すると、空席の表に反映し、解除すると元に戻る", async ({ page }) => {
	const store = await openStore(page, { ledger: "one" });
	await page.goto(`${store.root}/availability`);
	const slots = page.getByTestId("slots");
	await expect(slots).toContainText("受付中");
	await page.getByRole("button", { name: "時間帯を指定して停止する" }).click();
	const form = page.getByRole("dialog", { name: "ネット予約の受付停止" });
	await form.getByRole("button", { name: "受付を停止する", exact: true }).click();
	await expect(page.getByTestId("web-stop")).toHaveCount(1);
	await expect(slots).toContainText("受付停止中");
	await expect(slots).not.toContainText("受付中");
	expect(store.state.overrides).toMatchObject([{ kind: "web_stop", seatTypeId: null }]);
	await page
		.getByTestId("web-stop")
		.getByRole("button", { name: /解除する$/ })
		.click();
	await expect(page.getByText("停止する時間帯は設定されていません")).toBeVisible();
	await expect(slots).toContainText("受付中");
	expect(store.state.overrides).toEqual([]);
});

test("以降の予約をまとめて遅らせ、1 回の操作で元に戻せる", async ({ page }) => {
	const store = await openStore(page, { ledger: "one" });
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	const [before] = rowsOf(store);
	await tool(page, "予約を一括で移動する");
	const sheet = page.getByRole("dialog", { name: "予約を一括で移動する" });
	await sheet.getByRole("button", { name: "1件を移動する" }).click();
	await expect(sheet).toBeHidden();
	await expect.poll(() => rowsOf(store)[0]!.startMs - before!.startMs).toBe(30 * 60_000);
	await ledger
		.toast(/1件の予約を移動しました/)
		.getByRole("button", { name: "元に戻す" })
		.click();
	await expect.poll(() => rowsOf(store)[0]!.startMs).toBe(before!.startMs);
});

test("1 組を離れた 2 卓に分け、使用中の卓は残りの席数の範囲で相席にできる", async ({ page }, { project }) => {
	test.skip(project.name === "phone", "内容は同じため、幅の広い画面で確認する");
	const store = await openStore(page, { ledger: "one" });
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	await ledger.create({ name: "見本 五郎", party: 4 });
	await ledger.press("見本 五郎", "卓を変更する");
	const picker = page.getByRole("dialog", { name: /卓の選択/ });
	await picker.getByRole("radio", { name: "複数の卓に分ける" }).click();
	for (const table of await picker.getByRole("button", { pressed: true }).all()) {
		if ((await table.textContent())?.includes("席")) await table.click();
	}
	await picker.getByRole("button", { name: /^T1\s?2席$/ }).click();
	await expect(picker.getByText("合計 2席／予約 4名")).toBeVisible();
	await picker.getByRole("button", { name: /^T3\s?2席$/ }).click();
	await picker.getByRole("button", { name: /に配席する$/ }).click();
	await expect(picker).toBeHidden();
	const seatsOf = (name: string) => {
		const row = rowsOf(store).find((item) => item.guestName === name)!;
		return (store.state.seats[row.id] ?? []).map((seat) => store.state.tables[seat.tableId]!.name).sort();
	};
	await expect.poll(() => seatsOf("見本 五郎")).toEqual(["T1", "T3"]);

	// 6 席の卓を 2 名が使用しているため、残りの 4 席に 2 名を案内できる
	await ledger.create({ name: "見本 六郎", party: 2 });
	await ledger.changeTable("見本 六郎", "T8");
	await ledger.create({ name: "見本 七郎", party: 2 });
	await ledger.press("見本 七郎", "卓を変更する");
	await picker.getByRole("button", { name: "T8 を相席にする（残り4席）" }).click();
	await expect(picker).toBeHidden();
	await expect.poll(() => [seatsOf("見本 六郎"), seatsOf("見本 七郎")]).toEqual([["T8"], ["T8"]]);
});

test("卓が未定の予約を着席にするときは、卓を選択してそのまま着席中に変わる", async ({ page }, { project }) => {
	test.skip(project.name === "phone", "内容は同じため、幅の広い画面で確認する");
	const one = ledgerOf("one");
	const [booked] = Object.values(one.reservations);
	const row = { ...booked!, guestName: "見本 八郎", partySize: 2, isUnassigned: true };
	const store = await openStore(page, { ledger: { ...one, reservations: { [row.id]: row }, seats: {} } });
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	await ledger.press("見本 八郎", "着席する");
	const picker = page.getByRole("dialog", { name: "見本 八郎 様の卓の選択" });
	await picker.getByRole("button", { name: /^T1\s/ }).click();
	await expect(picker).toBeHidden();
	await expect.poll(() => rowsOf(store)[0]!.status).toBe("seated");
	expect(store.state.seats[row.id]!.map((seat) => store.state.tables[seat.tableId]!.name)).toEqual(["T1"]);
	expect(types(store)).toEqual(["reservation.action"]);
});

test("予約の卓を使用中のときは、通知から空いている卓を選択して着席にする", async ({ page }, { project }) => {
	test.skip(project.name === "phone", "内容は同じため、幅の広い画面で確認する");
	const one = ledgerOf("one");
	const [booked] = Object.values(one.reservations);
	const row = { ...booked!, guestName: "見本 九郎", partySize: 2 };
	// カウンターは 2 組が同時に着席できるため、テーブル席の予約にする
	const { id: tableId } = Object.values(one.tables).find((table) => table.name === "T1")!;
	const seats = { [row.id]: [{ ...one.seats[row.id]![0]!, tableId }] };
	const store = await openStore(page, { ledger: { ...one, reservations: { [row.id]: row }, seats } });
	const namesOf = (id: string) => store.state.seats[id]!.map((seat) => store.state.tables[seat.tableId]!.name);
	// 前のお客様が同じ卓に滞在している（使用不可の卓は警告だけで着席にできるので、ここでは確かめない）
	expect(
		store.apply({
			type: "walk_in.seat",
			id: crypto.randomUUID(),
			code: "BEFORE",
			partySize: 2,
			tableIds: [tableId],
			durationMinutes: 30,
			details: { guestName: "見本 十郎" },
		}).outcome,
	).toBe("applied");
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	await ledger.press("見本 九郎", "着席する");
	await page.getByTestId("toast").getByRole("button", { name: "卓を選択する" }).click();
	const picker = page.getByRole("dialog", { name: "見本 九郎 様の卓の選択" });
	await expect(picker).toBeVisible();
	if (process.env.SHOTS) await page.screenshot({ path: `shots/reservation/${project.name}-seat-elsewhere.png` });
	await picker.getByRole("button", { name: /^T2\s/ }).click();
	await expect(picker).toBeHidden();
	await expect.poll(() => store.state.reservations[row.id]!.status).toBe("seated");
	expect(namesOf(row.id)).toEqual(["T2"]);
});

test("席の重複は、ホームの要対応から退店を登録すると一覧から消え、件数が 1 件減る", async ({ page }) => {
	const one = ledgerOf("one");
	const [booked] = Object.values(one.reservations);
	const table = Object.values(one.tables).find((item) => item.isActive && !item.isShared)!;
	const seat = { ...one.seats[booked!.id]![0]!, tableId: table.id };
	const store = await openStore(page, { ledger: one });
	const nowMs = store.nowMs();
	// 退店の登録が漏れたまま、同じ卓に次の組も着席している
	const seated = (id: string, name: string, minutesAgo: number) => {
		const span = { startMs: nowMs - minutesAgo * 60_000, endMs: nowMs + 60 * 60_000 };
		const row = {
			...booked!,
			...span,
			id,
			code: id.slice(0, 6),
			externalId: null,
			guestName: name,
			status: "seated" as const,
			arrivedMs: span.startMs,
			seatedMs: span.startMs,
		};
		return { row, seat: { ...seat, ...span, isBlocking: true } };
	};
	const [first, next] = [
		seated(crypto.randomUUID(), "見本 十一郎", 120),
		seated(crypto.randomUUID(), "見本 十二郎", 10),
	];
	const item = {
		id: crypto.randomUUID(),
		kind: "overlap" as const,
		reservationId: next.row.id,
		status: "open" as const,
		payload: { code: "overlapped", reservationIds: [first.row.id] },
		handledBy: null,
		handledName: null,
		handledMs: null,
		createdMs: nowMs - 10 * 60_000,
	};
	store.state = {
		...store.state,
		reservations: { [first.row.id]: first.row, [next.row.id]: next.row },
		seats: { [first.row.id]: [first.seat], [next.row.id]: [next.seat] },
		inbox: { [item.id]: item },
	};
	const count = page.getByRole("group", { name: "要対応", exact: true });
	await page.goto(store.root);
	await expect(count).toContainText("1件");
	await page.getByRole("link", { name: "見本 十一郎 様の退店を登録する" }).click();
	const ledger = new Ledger(page, store.root);
	await expect(ledger.panel).toContainText("見本 十一郎");
	await ledger.panel.getByRole("button", { name: "退店する", exact: true }).click();
	await expect.poll(() => store.state.inbox[item.id]!.status).toBe("done");
	await page.goto(store.root);
	await expect(count).toContainText("0件");
	await expect(page.getByRole("link", { name: /の退店を登録する$/ })).toHaveCount(0);
});

test("予約一覧は、暗い配色の端末でも白い紙に収まる形で印刷できる", async ({ page }, { project }) => {
	test.skip(project.name === "phone", "印刷の内容は画面の幅によらない");
	const store = await openStore(page, { theme: "dark" });
	await page.goto(`${store.root}/print?for=kitchen`);
	const paper = page.getByTestId("paper");
	await expect(paper).toContainText("予約一覧（厨房用）");
	// 厨房用には、お客様のお名前と電話番号を印刷しない
	await expect(paper).not.toContainText(/(?<!お子|お客)様/);
	await expect(paper).not.toContainText("090-");
	await page.getByRole("radio", { name: "ホール用" }).click();
	await expect(paper).toContainText("予約一覧（ホール用）");
	await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
	await page.emulateMedia({ media: "print" });
	await expect(page.getByRole("button", { name: "印刷する" })).toBeHidden();
	const { background, clipped } = await paper.evaluate((element) => {
		let clippedBy = 0;
		for (let parent = element.parentElement; parent; parent = parent.parentElement) {
			if (getComputedStyle(parent).overflowY !== "visible" && parent.clientHeight < element.scrollHeight) clippedBy++;
		}
		return { background: getComputedStyle(element).backgroundColor, clipped: clippedBy };
	});
	expect(background).toBe("rgb(255, 255, 255)");
	expect(clipped).toBe(0);
});
