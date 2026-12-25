import { VOICE_FEATURE } from "@shared/domain/voice/feature";
import { openStore } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";
import { answerCalls, answerLive, CALL_ID, fakeSpeech, PHONE_CALL_ID, PHONE_TURNS, voiceData } from "../support/voice";

/** 電話の AI の試用。会話の中身は API の結合テストで見る。ここでは画面の進み方を見る */
const features = [VOICE_FEATURE];

test("声で話す: 話し終えてから聞き、マイクが使えなくなったら文字に切り替わる", async ({ page }) => {
	const store = await openStore(page, { features });
	const { heard } = await answerCalls(page, [["3名様ですね。", "お名前をお願いします。"]]);
	const speech = await fakeSpeech(page, ["明日の19時に3人で", { error: "not-allowed" }]);
	await page.goto(`${store.root}/calls/try`);
	await page.getByRole("button", { name: "電話をかける" }).click();
	await expect(page.getByText("お名前をお願いします。")).toBeVisible();
	await expect(page.getByText(/マイクの使用が許可されていません/)).toBeVisible();
	await expect(page.getByRole("status").filter({ hasText: "文字を入力してください" })).toBeVisible();
	expect(heard).toMatchObject([{ event: "heard", text: "明日の19時に3人で", afterSeq: 1, cutIn: false }]);
	// あいさつは 1 文ずつ読み、もう話した文は読み直さない
	expect((await speech.spoken()).filter((text) => text.startsWith("お電話ありがとう"))).toHaveLength(1);
});

test("文字で話す: 届かなければ同じ発話を送り直せて、切ると伝言と感想が出る", async ({ page, guard }) => {
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page, { features });
	const { heard, state } = await answerCalls(page, [["お名前をお願いします。"]]);
	await page.goto(`${store.root}/calls/try`);
	await page.getByRole("radio", { name: "文字で入力する" }).click();
	await page.getByRole("button", { name: "電話をかける" }).click();
	const words = page.getByLabel("お客様の言葉");
	await words.fill("明日の19時に3人で");
	state.isDown = true;
	await words.press("Enter");
	await expect(page.getByRole("alert")).toContainText("送信できませんでした");
	// 送った言葉は、返事が来るまで会話に残す
	await expect(page.getByText("明日の19時に3人で", { exact: true })).toBeVisible();
	state.isDown = false;
	await page.getByRole("button", { name: "再送信" }).click();
	await expect(page.getByText("お名前をお願いします。")).toBeVisible();
	expect(heard).toHaveLength(1);

	await page.getByRole("button", { name: "電話を切る" }).click();
	await expect(page.getByText("通話が終わりました")).toBeVisible();
	await expect(page.getByText("アレルギーの確認")).toBeVisible();
	await expect(page.getByRole("radio", { name: "良かった" })).toBeVisible();
	await expect(page.getByRole("link", { name: "通話の記録を表示" })).toBeVisible();
});

test("音声 AI と話す: 声を流し終えてから返し、マイクの声を送り、切れたら結果を出す", async ({ page }) => {
	const store = await openStore(page, { features });
	const line = await answerLive(page, "お名前をお願いします。");
	await page.goto(`${store.root}/calls/try`);
	await expect(page.getByText("お試しの音声 AI に接続します")).toBeVisible();
	await page.getByRole("button", { name: "電話をかける" }).click();
	// 声を流し終えた合図が届いてから、次の言葉が進む
	await expect(page.getByText("お名前をお願いします。")).toBeVisible();
	await expect(page.getByRole("status").filter({ hasText: "お話しください" })).toBeVisible();
	await expect.poll(() => line.micFrames).toBeGreaterThan(5);
	expect(line).toMatchObject({ tickets: ["once"], played: 1 });
	await line.drop();
	await expect(page.getByText("通話が終わりました")).toBeVisible();
	await expect(page.getByText("アレルギーの確認")).toBeVisible();
});

test("聞き取りに確認が要る通話を絞り、スタッフが変更した項目を見る", async ({ page }) => {
	const store = await openStore(page, { features });
	await page.goto(`${store.root}/calls`);
	const asked = page.waitForRequest(/\/voice\/calls\?.*needsCheck=true/);
	await page.getByRole("radio", { name: "要確認" }).click();
	await asked;
	await page.goto(`${store.root}/calls/${CALL_ID}`);
	await expect(page.getByText("一部確認が必要")).toBeVisible();
	await expect(page.getByRole("heading", { name: "スタッフが変更した項目" })).toBeVisible();
	await expect(page.getByText("山田 店長", { exact: false })).toBeVisible();
});

test("お客様からの電話の会話は、操作してから表示する", async ({ page }) => {
	const store = await openStore(page, { features });
	await page.route(`**/voice/calls/${PHONE_CALL_ID}/transcript`, (route) =>
		route.fulfill({ json: { success: true, data: { turns: PHONE_TURNS } } }),
	);
	await page.goto(`${store.root}/calls/${PHONE_CALL_ID}`);
	const words = page.getByText("28日の6時半に6人でお願いします");
	await expect(page.getByRole("button", { name: "会話を表示" })).toBeVisible();
	await expect(words).toHaveCount(0);
	await page.getByRole("button", { name: "会話を表示" }).click();
	await expect(words).toBeVisible();
});

test("番号が開通していれば、お客様からの電話への応答を始められる", async ({ page }) => {
	const store = await openStore(page, { features });
	const saved: unknown[] = [];
	await page.route("**/voice/settings", (route) => {
		if (route.request().method() !== "PUT") return route.fallback();
		const input = route.request().postDataJSON() as object;
		saved.push(input);
		const before = voiceData("many", "/voice/settings") as object;
		return route.fulfill({ json: { success: true, data: { ...before, ...input, lockNo: 4 } } });
	});
	await page.goto(`${store.root}/settings/voice`);
	await page.getByRole("checkbox", { name: /電話 AI が応答する/ }).check();
	await page.getByRole("button", { name: "保存" }).click();
	await expect.poll(() => saved).toMatchObject([{ isAnswering: true, lockNo: 3 }]);
});

test("許可していない店には、入口もページも出さない", async ({ page }) => {
	const store = await openStore(page);
	await page.goto(`${store.root}/calls`);
	await expect(page.getByText("ページが見つかりません")).toBeVisible();
	await page.goto(`${store.root}/settings`);
	await expect(page.getByRole("link", { name: /ネット予約の条件/ }).first()).toBeVisible();
	await expect(page.getByText("電話 AI")).toHaveCount(0);
});
