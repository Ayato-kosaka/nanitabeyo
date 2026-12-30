import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "@playwright/test";
import { openBilling, openOpsBilling } from "../support/billing";
import { openGuestPages } from "../support/guestPages";
import { ledgerWithInbox, openGuests } from "../support/guests";
import { openOrg } from "../support/org";
import { NEXT, openPay, openPayments, payPageOf, PAY_TOKEN } from "../support/payments";
import { SCREENS } from "../support/screens";
import { openStore, STORE_ID } from "../support/store";
import { openSetup } from "../support/storeSetup";
import { expect } from "../support/test";
import { openSampleDishes, sampleLedger } from "./sample";

/**
 * 画面の開き方。どの画面も架空のデータだけで表示し、API・データベース・認証情報を使用しない。
 * 模擬の応答は、試験（support/）と evidence-video の harness.mjs にあるものを使用する。
 */
export type Kit = { page: Page; allow: (pattern: RegExp) => void; cleanup: (work: () => void) => void };
export type Open = {
	/** app-business の画面の URL。app/routes.ts の経路との照合に使用する（ほかの配信元の画面には無い） */
	path?: string;
	run: (kit: Kit) => Promise<void>;
};
const REPO = resolve(__dirname, "../..");
const load = (file: string) => import(pathToFileURL(join(REPO, file)).href);

const seen = (page: Page, text: string | RegExp) =>
	expect(page.getByText(text).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });

/** app-business の画面。answer で模擬の応答を設定し、text が表示されるまで待つ */
export const at = (path: string, text: string | RegExp, answer: (kit: Kit) => Promise<unknown>): Open => ({
	path,
	run: async (kit) => {
		await answer(kit);
		await kit.page.goto(path);
		await seen(kit.page, text);
	},
});
/** 店舗の URL を表示する画面。撮影用の配信元の代わりに、見本のドメインを表示する。画面を開く前に呼び出す */
export const showSampleHost = (page: Page) =>
	page.addInitScript(() => {
		const { host, origin } = location;
		const toSample = (text: string) => text.replaceAll(origin, "https://example.com").replaceAll(host, "example.com");
		const replace = () => {
			const texts = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
			while (texts.nextNode()) {
				const { currentNode: node } = texts;
				if (node.nodeValue!.includes(host)) node.nodeValue = toSample(node.nodeValue!);
			}
			for (const field of document.querySelectorAll<HTMLInputElement>("input, textarea")) {
				if (field.value.includes(host)) field.value = toSample(field.value);
			}
			requestAnimationFrame(replace);
		};
		requestAnimationFrame(replace);
	});
export const withSampleHost = ({ path, run }: Open): Open => ({
	path,
	run: async (kit) => {
		await showSampleHost(kit.page);
		await run(kit);
	},
});
/** 店舗管理画面の URL の先頭 */
export const SHOP = `/app/${STORE_ID}`;
/** 模擬の応答。画面が使用する API ごとに、試験と同じものを選ぶ */
export const answers = {
	setup: ({ page }: Kit) => openSetup(page, { kind: "full" }),
	guests: ({ page }: Kit) => openGuests(page, { kind: "many", ledger: ledgerWithInbox("many", sampleLedger()) }),
	/** 操作動画と同じ料理。写真は料理と一致する */
	dishes: async ({ page }: Kit) => {
		await openStore(page, { ledger: sampleLedger() });
		await openSampleDishes(page);
	},
	org: ({ page }: Kit) => openOrg(page, { kind: "many", hasStore: true }),
	billing: ({ page }: Kit) => openBilling(page),
	payments: ({ page }: Kit) => openPayments(page),
	pay: ({ page }: Kit) => openPay(page, payPageOf()),
	review: ({ page }: Kit) => openSetup(page, { kind: "full", isOperator: true }),
	support: ({ page }: Kit) => openOrg(page, { kind: "many", isOperator: true }),
	opsBilling: ({ page }: Kit) => openOpsBilling(page),
};
export const PAY = `/pay/${PAY_TOKEN}?next=${NEXT}`;

/**
 * 店舗管理画面のうち、support/screens.ts にある画面。名前で指定する。
 * 表示の確認に使う文は、見本のデータで文が変わる画面だけ text で指定する
 */
export const store = (name: string, text?: string | RegExp): Open => {
	const screen = SCREENS.find((item) => item.name === name);
	if (!screen?.see.many) throw new Error(`support/screens.ts に、画面「${name}」の many がありません`);
	const { path, allows, features, see } = screen;
	return at(SHOP + path, text ?? see.many!, ({ page, allow }) => {
		if (allows) allow(allows);
		return openStore(page, { ledger: sampleLedger(), features });
	});
};
/** お客様の予約ページ（アプリを利用しない予約） */
export const guest = (path: string, text: string | RegExp, options: Parameters<typeof openGuestPages>[1] = {}): Open =>
	at(path, text, ({ page }) => openGuestPages(page, options));

/** 店舗向け紹介サイトなど、API を使用しないページ */
export const site = (path: string): Open => ({
	path,
	run: async ({ page }) => {
		await page.goto(path);
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
	},
});

/** 一般向け紹介サイト。別に配信する静的なページのため、撮影の間だけ配信する */
export const consumerSite = (): Open => ({ run: openConsumerSite });
async function openConsumerSite(kit: Kit): Promise<void> {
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
}

/** 一般向けアプリ。evidence-video の build-and-serve.sh で配信した web 版を、harness.mjs の模擬の応答で開く */
export const app = (path: string, text: string | RegExp): Open => ({
	run: async ({ page, allow }) => {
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
	},
});
