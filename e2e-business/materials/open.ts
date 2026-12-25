import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "@playwright/test";
import { openGuestPages } from "../support/guestPages";
import { SCREENS } from "../support/screens";
import { openStore } from "../support/store";
import { expect } from "../support/test";

/**
 * 画面の開き方。どの画面も架空のデータだけで表示し、API・データベース・認証情報を使用しない。
 * 模擬の応答は、試験（support/）と evidence-video の harness.mjs にあるものを使用する。
 */
export type Kit = { page: Page; allow: (pattern: RegExp) => void; cleanup: (work: () => void) => void };
export type Open = (kit: Kit) => Promise<void>;
const REPO = resolve(__dirname, "../..");
const load = (file: string) => import(pathToFileURL(join(REPO, file)).href);

const seen = (page: Page, text: string | RegExp) =>
	expect(page.getByText(text).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });

/** 店舗管理画面。support/screens.ts の名前で指定し、表示の確認に使う文もそのまま使用する */
export const store =
	(name: string): Open =>
	async ({ page, allow }) => {
		const screen = SCREENS.find((item) => item.name === name);
		if (!screen?.see.many) throw new Error(`support/screens.ts に、画面「${name}」の many がありません`);
		if (screen.allows) allow(screen.allows);
		const opened = await openStore(page, { ledger: "many", features: screen.features });
		await page.goto(opened.root + screen.path);
		await seen(page, screen.see.many);
	};

/** お客様の予約ページ（アプリを利用しない予約） */
export const guest =
	(path: string, text: string | RegExp, options: Parameters<typeof openGuestPages>[1] = {}): Open =>
	async ({ page }) => {
		await openGuestPages(page, options);
		await page.goto(path);
		await seen(page, text);
	};

/** 店舗向け紹介サイト */
export const site =
	(path: string): Open =>
	async ({ page }) => {
		await page.goto(path);
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
	};

/** 一般向け紹介サイト。別に配信する静的なページのため、撮影の間だけ配信する */
export const consumerSite = (): Open => async (kit) => {
	const { build, serve } = (await load("lp-consumer/build.mjs")) as {
		build: (out: string) => string;
		serve: (port: number, root: string) => Server;
	};
	const out = mkdtempSync(join(tmpdir(), "lp-consumer-"));
	build(out);
	const server = serve(0, out);
	await new Promise((done) => server.once("listening", done));
	kit.cleanup(() => {
		server.close();
		rmSync(out, { recursive: true });
	});
	const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	kit.allow(new RegExp(`^よそへの通信: ${origin}$`));
	await kit.page.goto(origin);
	await expect(kit.page.getByRole("heading", { level: 1 })).toBeVisible();
};

/** 一般向けアプリ。evidence-video の build-and-serve.sh で配信した web 版を、harness.mjs の模擬の応答で開く */
export const app =
	(path: string, text: string | RegExp): Open =>
	async ({ page, allow }) => {
		process.env.EVIDENCE_REPO ??= REPO;
		const { BASE, installMocks } = await load(".claude/skills/evidence-video/scenarios/harness.mjs");
		await installMocks(page);
		// harness.mjs は、読み込み中の表示の部品だけを外部から取得する。撮影では使用しないため、遮断する
		await page.route(/cdn\.jsdelivr\.net/, (route) => route.abort());
		// installMocks が全件の要求に模擬の応答を返すため、外部へは送信されない。要求の記録だけを検査の対象から除く
		allow(/./);
		await page.addInitScript(() => {
			for (const key of ["search_tutorial_seen_v1", "my_dishes_spotlight_tutorial_seen_v1"]) {
				localStorage.setItem(key, "true");
			}
		});
		await page.goto(BASE + path);
		await seen(page, text);
	};
