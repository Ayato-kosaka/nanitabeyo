import type { Page } from "@playwright/test";
import { Ledger } from "../support/ledger";
import { openStore, type FakeStore } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";

/** 電話のメモから予約を登録する（#2282）。試験の中の «いま» は 2026-12-24（木）18:00 */
const openForm = async (page: Page, root: string) => {
	await page.goto(`${root}/ledger?new=1`);
	const form = page.getByRole("dialog", { name: "予約を登録する" });
	await form.getByRole("button", { name: "メモから入力" }).click();
	return form;
};
type Form = Awaited<ReturnType<typeof openForm>>;
const read = async (form: Form, text: string) => {
	await form.getByLabel("メモ", { exact: true }).fill(text);
	await form.getByRole("button", { name: "読み取って入力する" }).click();
};
const save = (form: Form) => form.getByRole("button", { name: /登録する$|受け付ける$/ }).last();
const created = (store: FakeStore) =>
	store.received.flatMap(({ command }) => (command.type === "reservation.create" ? [command] : []));

test("メモを読み取り、確信の低い項目を確認してから登録する @smoke", async ({ page }) => {
	const store = await openStore(page, { ledger: "one" });
	const form = await openForm(page, store.root);
	await read(form, "本日の8時 大人4人子ども1人 御手洗様 090-0000-7716 窓側希望");
	await expect(form.getByTestId("booking-summary")).toContainText("20:00 5名");
	await expect(form.getByLabel("お名前", { exact: true })).toHaveValue("御手洗");
	await expect(form.getByLabel("電話番号", { exact: true })).toHaveValue("090-0000-7716");
	await expect(form.getByLabel("お客様の要望", { exact: true })).toHaveValue("窓側希望");

	// 確認が済むまでは登録できない。入力欄で Enter を押しても登録されない
	await expect(form.getByText("確認が必要な項目が1件あります", { exact: true })).toBeVisible();
	await expect(save(form)).toBeDisabled();
	await form.getByLabel("電話番号", { exact: true }).press("Enter");
	await expect(form).toBeVisible();
	expect(created(store)).toHaveLength(0);

	await form.getByRole("button", { name: "時刻を確認済みにする" }).click();
	await save(form).click();
	await expect(form).toBeHidden();
	await expect.poll(() => created(store).length).toBe(1);
	expect(created(store)[0]).toMatchObject({
		source: "phone",
		partySize: 5,
		childCount: 1,
		startMs: Date.parse("2026-12-24T20:00:00+09:00"),
		details: { guestName: "御手洗", guestPhoneE164: "+819000007716", guestRequest: "窓側希望" },
	});
});

test("空席が無い時刻では、前後の時刻の候補を表示し、選ぶと登録できる", async ({ page }) => {
	const store = await openStore(page);
	const form = await openForm(page, store.root);
	await read(form, "本日19時15分 6名 御手洗様 090-0000-7716");
	const seat = form.getByTestId("seat-result");
	await expect(seat).toHaveAttribute("data-placed", "false");
	// 候補は、入力欄までスクロールしなくても見える所に出る
	const times = form.getByTestId("memo-result").getByRole("button", { name: /^\d{1,2}:\d{2}$/ });
	await expect(times.first()).toBeVisible();
	const time = (await times.first().textContent())!;
	await times.first().click();
	// 1 日分の空席は別のスレッドで計算する
	await expect(seat).toHaveAttribute("data-placed", "true", { timeout: 20_000 });
	await expect(form.getByTestId("booking-summary")).toContainText(`${time} 6名`);
	await save(form).click();
	await expect.poll(() => created(store).length).toBe(1);
});

test("通信が切断されていても、メモを読み取って登録でき、接続の回復後に 1 件だけ届く", async ({ page, guard }) => {
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page, { ledger: "one" });
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	store.isCut = true;
	// 画面を読み込み直さずに開く
	await page
		.getByRole("button", { name: "予約を登録する" })
		.or(page.getByRole("link", { name: "予約を登録する" }))
		.first()
		.click();
	const form = page.getByRole("dialog", { name: "予約を登録する" });
	await form.getByRole("button", { name: "メモから入力" }).click();
	await read(form, "本日20時 2名 御手洗様 090-0000-7716");
	await save(form).click();
	await expect(form).toBeHidden();
	await expect(ledger.pending).toHaveText("未送信 1 件");
	await expect(page.getByTestId("strip-offline")).toBeVisible();
	expect(created(store)).toHaveLength(0);

	store.isCut = false;
	await expect(page.getByTestId("strip-offline")).toBeHidden({ timeout: 40_000 });
	await expect(ledger.pending).toHaveCount(0);
	expect(created(store)).toHaveLength(1);
});

test("切断中に端末に台帳が無い日を読み取った場合は、理由を表示し、接続の回復後に入力した内容で登録できる", async ({
	page,
	guard,
}) => {
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page, { ledger: "one" });
	const form = await openForm(page, store.root);
	store.isCut = true;
	await read(form, "明日20時 2名 御手洗様 090-0000-7716");
	const reason = form.getByText("この日の台帳を読み込めないため、登録できません");
	await expect(reason).toBeVisible({ timeout: 20_000 });
	expect(created(store)).toHaveLength(0);

	store.isCut = false;
	await expect(reason).toBeHidden({ timeout: 40_000 });
	await expect(form.getByLabel("お名前", { exact: true })).toHaveValue("御手洗");
	await save(form).click();
	await expect.poll(() => created(store).length).toBe(1);
	expect(created(store)[0]).toMatchObject({ startMs: Date.parse("2026-12-25T20:00:00+09:00"), partySize: 2 });
});

test("録音した内容を文章に変換し、氏名と電話番号も確認してから登録する", async ({ page }) => {
	// 端末のマイクの代わりに、画面の中で作った音を録音する
	await page.addInitScript(() => {
		navigator.mediaDevices.getUserMedia = async () => {
			const audio = new AudioContext();
			const sound = audio.createOscillator();
			const output = audio.createMediaStreamDestination();
			sound.connect(output);
			sound.start();
			return output.stream;
		};
	});
	const store = await openStore(page, { ledger: "one" });
	const form = await openForm(page, store.root);
	await form.getByRole("button", { name: "録音する" }).click();
	await expect(form.getByText("録音中 0:02")).toBeVisible();
	await form.getByRole("button", { name: "録音を終了する" }).click();
	await expect(form.getByLabel("お名前", { exact: true })).toHaveValue("鈴木");
	for (const item of ["時刻", "お名前", "電話番号"])
		await form.getByRole("button", { name: `${item}を確認済みにする` }).click();
	await save(form).click();
	await expect.poll(() => created(store).length).toBe(1);
	expect(created(store)[0]).toMatchObject({ partySize: 5, childCount: 1, details: { guestName: "鈴木" } });
});

test("マイクの使用が拒否された場合は、理由を表示し、文章で入力できる", async ({ page }) => {
	await page.addInitScript(() => {
		navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("denied", "NotAllowedError"));
	});
	const store = await openStore(page, { ledger: "one" });
	const form = await openForm(page, store.root);
	await form.getByRole("button", { name: "録音する" }).click();
	await expect(form.getByText("マイクを使用できません")).toBeVisible();
	await read(form, "本日20時 2名 御手洗様");
	await expect(form.getByLabel("お名前", { exact: true })).toHaveValue("御手洗");
});
