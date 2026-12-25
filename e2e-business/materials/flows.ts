import type { Locator, Page } from "@playwright/test";
import { openStore } from "../support/store";
import type { Device } from "./screens";
import type { Scene } from "./scene";

/**
 * 操作動画の場面の一覧。場面を追加・変更した場合は、このファイルだけを変更する。
 *
 * 1 本は 60 秒以内とし、超える場合は場面を分ける。長さ・説明の文・表示の問題は、書き出しの後に検査する。
 * 説明の文（say）は、直後の操作の内容を書く。画面の名称は、製品の表示と一致させる。
 */
export type Flow = {
	id: string;
	title: string;
	text: string;
	/** screens.ts の章 */
	chapter: string;
	device: Device;
	/** 再生前に表示する画面。何番目の説明の画面を使用するか */
	poster?: number;
	/** 最初の画面を開く。録画には含めない */
	open: (page: Page) => Promise<void>;
	play: (scene: Scene) => Promise<void>;
	/** screens.ts と同じ基準で付ける */
	isPublic?: boolean;
};

const openAt = async (page: Page, path: string, ready: Locator) => {
	const store = await openStore(page);
	await page.goto(store.root + path);
	await ready.first().waitFor();
};

export const FLOWS: readonly Flow[] = [
	{
		id: "flow-reservation-new",
		title: "予約の登録",
		text: "電話を受けながら、1 つの画面で予約を登録する。卓は自動で決まり、満席の場合は登録できる別の時刻を表示する。",
		chapter: "store",
		device: "pc",
		poster: 2,
		isPublic: true,
		open: (page) => openAt(page, "/ledger", page.locator("[data-card]")),
		play: async (scene) => {
			const { page } = scene;
			const form = page.getByRole("dialog", { name: "予約を登録する" });
			const result = form.getByTestId("seat-result");
			// 説明の文と画面の内容が一致しない場合に失敗とするため、配席の結果を待つ
			const placed = form.locator("[data-testid=seat-result][data-placed=true]");
			const full = form.locator("[data-testid=seat-result][data-placed=false]");
			await scene.start();
			scene.say("台帳の画面で「予約を登録する」を選択します");
			await scene.tap(page.getByRole("button", { name: "予約を登録する" }), { wait: placed });
			scene.say("日時と人数に合う空席へ、自動で配席します");
			await scene.zoom(result);
			scene.hold(2);
			await scene.still("配席先の卓と利用できる時間を、登録の前に確認できる。", result);
			scene.say("満席の場合は、登録できる別の時刻を表示します");
			await scene.tap(form.getByRole("button", { name: "4名", exact: true }), { wait: full });
			await scene.zoom(result);
			scene.hold(1.8);
			await scene.still("満席の場合は、理由と、登録できる別の時刻を表示する。", result);
			scene.say("提案された時刻を選択すると、その内容で配席します");
			await scene.tap(result.getByRole("button"), { wait: placed });
			scene.hold(1);
			await scene.zoom();
			scene.say("お名前と電話番号を入力して、予約を登録します");
			await scene.type(form.getByLabel("お名前"), "二階堂 早苗");
			await scene.type(form.getByLabel("電話番号"), "090-0000-4821");
			const card = page.locator("[data-card]", { hasText: "二階堂 早苗" });
			await scene.tap(form.getByRole("button", { name: "予約を登録する" }), { wait: card });
			scene.say("登録した予約は、すぐに予約台帳へ反映されます");
			await scene.zoom(card);
			scene.hold(1.8);
			await scene.still("登録した予約は、該当の卓に表示される。", card);
		},
	},
];
