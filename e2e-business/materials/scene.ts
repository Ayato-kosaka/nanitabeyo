import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JSHandle, Locator, Page } from "@playwright/test";
import { inspect, settle } from "./page-state";

/**
 * 操作動画の撮影。操作のたびに、実際の画面を 2 倍の解像度で 1 枚ずつ取り込み、操作の並び（items）とともに保存する。
 *
 * 【設計】
 * - 読み込みの待ち時間は取り込まない。このため、動画に操作の無い時間が残らず、実行環境の速さにも左右されない
 * - カーソル・押した位置の輪・説明の文・拡大は、compose.py が書き出しのときに重ねる
 * - 秒数はすべて等倍で書く。1.5 倍速への変換は compose.py が行う
 */
type Point = [number, number];
type Rect = [number, number, number, number];
type Item =
	| { k: "frame"; f: string; fade: number }
	| { k: "run"; files: string[]; s: number; points?: Point[] }
	| { k: "move"; x: number; y: number }
	| { k: "press"; x: number; y: number; isHeld?: boolean }
	| { k: "release" }
	| { k: "dwell"; s: number }
	| { k: "caption"; text: string }
	| { k: "zoom"; rect: Rect | null; s: number };

/** 説明の文の最大の字数。2 行に収まり、表示している間に読み終える長さとする */
const CAPTION_MAX = { pc: 44, phone: 25 };
const ease = (p: number) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2);

export class Scene {
	private readonly items: Item[] = [];
	private readonly stills: { file: string; text: string; mark: Rect | null }[] = [];
	private readonly problems = new Set<string>();
	private readonly size: { width: number; height: number };
	private zoomed: Rect | null = null;
	private last = { mark: "", file: "" };
	private count = 0;
	private caption = "";

	constructor(
		readonly page: Page,
		readonly device: "pc" | "phone",
		private readonly dir: string,
	) {
		this.size = page.viewportSize()!;
		mkdirSync(dir, { recursive: true });
	}

	/** 撮影の開始。画面を開いてから呼び出す */
	async start(): Promise<void> {
		await this.shot(0.3);
		this.hold(0.35);
	}
	/** 画面の下に表示する説明。この後の操作に対応する */
	say(text: string): void {
		const max = CAPTION_MAX[this.device];
		if ([...text].length > max) throw new Error(`説明は ${max} 字以内とする（現在 ${[...text].length} 字）: ${text}`);
		this.caption = text;
		this.items.push({ k: "caption", text });
	}
	/** 操作の結果を表示する時間（秒） */
	hold(s = 1.4): void {
		this.items.push({ k: "dwell", s });
	}
	/** 操作によらず表示が変わる画面を表示する（自動の送信など） */
	async see(target: Locator): Promise<void> {
		await target.first().waitFor({ state: "visible" });
		await this.shot();
	}
	/** 選択する。該当する部品が複数ある場合は、先頭を選択する。wait には、操作の後に表示される部品を渡す */
	async tap(target: Locator, { wait, after = 0.45 }: { wait?: Locator; after?: number } = {}): Promise<void> {
		const at = await this.moveTo(target);
		this.items.push({ k: "press", x: at[0], y: at[1] });
		await target.first().click();
		await wait?.first().waitFor({ state: "visible" });
		await this.shot();
		this.hold(after);
	}
	/** 一覧から項目を選択する（select 要素） */
	async select(target: Locator, label: string): Promise<void> {
		const at = await this.moveTo(target);
		this.items.push({ k: "press", x: at[0], y: at[1] });
		await target.first().selectOption({ label });
		await this.shot();
		this.hold(0.5);
	}
	/** 入力する。文字が増える様子を数枚で表示する。入力済みの内容がある場合は、全体を選択して上書きする */
	async type(target: Locator, text: string): Promise<void> {
		await this.tap(target, { after: 0.1 });
		if (await target.first().inputValue()) {
			await target.first().selectText();
			await this.shot(0);
			this.hold(0.35);
		}
		const chars = [...text];
		const size = Math.ceil(chars.length / 5);
		for (let at = 0; at < chars.length; at += size) {
			await target.first().pressSequentially(chars.slice(at, at + size).join(""));
			this.items.push({ k: "frame", f: await this.grab(), fade: 0 }, { k: "dwell", s: 0.085 * size });
		}
		await this.shot();
		this.hold(0.35);
	}
	/** 指定した部品が見える位置まで、滑らかにスクロールする */
	async reveal(target: Locator, at = 0.4): Promise<void> {
		const holder = await this.scroller(target);
		const top = await target.first().evaluate((node) => node.getBoundingClientRect().top);
		await this.scroll(top - this.size.height * at, holder);
	}
	async scroll(dy: number, holder?: JSHandle<Element>): Promise<void> {
		const box = holder ?? (await this.scroller());
		const [from, max] = await box.evaluate((node) => [node.scrollTop, node.scrollHeight - node.clientHeight] as const);
		const to = Math.max(0, Math.min(max, from + dy));
		if (Math.abs(to - from) < 3) return;
		const s = 0.45 + Math.abs(to - from) / 1500;
		const steps = Math.max(6, Math.min(26, Math.round(s * 16)));
		const files: string[] = [];
		for (let step = 1; step <= steps; step++) {
			await box.evaluate(
				(node, top) => {
					node.scrollTo({ top, behavior: "instant" });
					return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
				},
				from + (to - from) * ease(step / steps),
			);
			files.push(await this.grab());
		}
		this.items.push({ k: "run", files, s });
		await this.shot(0.1);
		this.hold(0.25);
	}
	/** ドラッグする（マウス） */
	async drag(from: Locator, to: Point): Promise<void> {
		const box = await this.box(from);
		const start: Point = [box[0] + Math.min(40, box[2] / 2), box[1] + box[3] / 2];
		const { mouse } = this.page;
		this.items.push({ k: "move", x: start[0], y: start[1] }, { k: "dwell", s: 0.3 });
		this.items.push({ k: "press", x: start[0], y: start[1], isHeld: true });
		await mouse.move(...start);
		await mouse.down();
		const files: string[] = [];
		const points: Point[] = [];
		for (let step = 1; step <= 22; step++) {
			const p = ease(step / 22);
			const at: Point = [start[0] + (to[0] - start[0]) * p, start[1] + (to[1] - start[1]) * p];
			await mouse.move(...at);
			await this.page.waitForTimeout(30);
			files.push(await this.grab());
			points.push(at);
		}
		this.items.push({ k: "run", files, points, s: 1.5 }, { k: "dwell", s: 0.35 });
		await mouse.up();
		this.items.push({ k: "release" });
		await this.shot();
		this.hold(0.5);
	}
	/** 指定した部品がすべて入る範囲を拡大する。引数が無い場合は、全体の表示に戻す */
	async zoom(...targets: Locator[]): Promise<void> {
		this.zoomed = targets.length > 0 ? this.fit(await this.around(targets, 110), 1.9) : null;
		this.items.push({ k: "zoom", rect: this.zoomed, s: 0.7 });
	}
	/** 要点の静止画。mark の部品を枠で示す */
	async still(text: string, mark?: Locator): Promise<void> {
		await settle(this.page);
		this.stills.push({ file: await this.grab(), text, mark: mark ? await this.box(mark) : null });
	}
	/** 操作の並びを保存する。画面の問題がある場合は失敗とする */
	save(meta: object): string {
		const file = join(this.dir, "scene.json");
		writeFileSync(file, JSON.stringify({ ...meta, size: this.size, items: this.items, stills: this.stills }));
		if (this.problems.size > 0) throw new Error([...this.problems].join("\n"));
		return file;
	}

	private async shot(fade = 0.18): Promise<void> {
		await settle(this.page);
		for (const problem of await inspect(this.page)) this.problems.add(`${problem}（手順「${this.caption}」）`);
		this.items.push({ k: "frame", f: await this.grab(), fade });
	}
	/** 画面を 1 枚取り込む。前回と同じ画面の場合は、前回のファイルを使用する */
	private async grab(): Promise<string> {
		const body = await this.page.screenshot({ type: "jpeg", quality: 93, caret: "initial" });
		const mark = createHash("md5").update(body).digest("hex");
		if (mark !== this.last.mark) {
			this.last = { mark, file: join(this.dir, `${String(++this.count).padStart(4, "0")}.jpg`) };
			writeFileSync(this.last.file, body);
		}
		return this.last.file;
	}
	private async moveTo(target: Locator): Promise<Point> {
		await target.first().waitFor({ state: "visible" });
		if (!(await this.isInView(target))) await this.reveal(target);
		const box = await this.box(target);
		const at: Point = [box[0] + box[2] / 2, box[1] + box[3] / 2];
		const area = this.zoomed;
		const isOutside =
			area && !(at[0] > area[0] && at[0] < area[0] + area[2] && at[1] > area[1] && at[1] < area[1] + area[3]);
		// 選択する位置が拡大の範囲の外にある場合は、位置が見えるように全体の表示へ戻す
		if (isOutside) await this.zoom();
		this.items.push({ k: "move", x: at[0], y: at[1] });
		if (this.device === "pc") {
			await this.page.mouse.move(...at);
			await this.shot(0.08);
		}
		this.items.push({ k: "dwell", s: 0.3 });
		return at;
	}
	private async box(target: Locator): Promise<Rect> {
		const box = await target.first().boundingBox();
		if (!box) throw new Error(`画面に表示されていません: ${target}`);
		return [box.x, box.y, box.width, box.height];
	}
	private async around(targets: Locator[], pad: number): Promise<Rect> {
		const boxes = await Promise.all(targets.map((target) => this.box(target)));
		const x = Math.min(...boxes.map((box) => box[0])) - pad;
		const y = Math.min(...boxes.map((box) => box[1])) - pad;
		const right = Math.max(...boxes.map((box) => box[0] + box[2])) + pad;
		return [x, y, right - x, Math.max(...boxes.map((box) => box[1] + box[3])) + pad - y];
	}
	/** 画面と同じ縦横の比で、範囲がすべて入る大きさにする。全体とほぼ同じ場合は拡大しない */
	private fit([x, y, w, h]: Rect, max: number): Rect | null {
		const { width, height } = this.size;
		const wide = Math.min(width, Math.max(w, (h * width) / height, width / max));
		if (wide > width * 0.97) return null;
		const tall = (wide * height) / width;
		const left = Math.max(0, Math.min(width - wide, x + w / 2 - wide / 2));
		return [left, Math.max(0, Math.min(height - tall, y + h / 2 - tall / 2)), wide, tall];
	}
	private isInView(target: Locator): Promise<boolean> {
		return target.first().evaluate((node) => {
			const box = node.getBoundingClientRect();
			if (box.top < 8 || box.top + Math.min(box.height, 60) > innerHeight - 8) return false;
			const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
			return !hit || node.contains(hit) || hit.contains(node) || !!hit.closest("label")?.contains(node);
		});
	}
	/** スクロールできる部分を探す。部品を渡した場合はその祖先、無い場合は画面で最も広い部分とする */
	private async scroller(target?: Locator): Promise<JSHandle<Element>> {
		const from = target ? await target.first().elementHandle() : null;
		return this.page.evaluateHandle((start) => {
			const canScroll = (node: Element) =>
				node.scrollHeight - node.clientHeight > 4 && /auto|scroll/.test(getComputedStyle(node).overflowY);
			for (let up = start?.parentElement; up; up = up.parentElement) if (canScroll(up)) return up;
			const area = (node: Element) => node.clientHeight * node.clientWidth;
			const inner = [...document.querySelectorAll("main, main *, [role=dialog] *")]
				.filter(canScroll)
				.sort((a, b) => area(b) - area(a))[0];
			return start || !inner ? document.scrollingElement! : inner;
		}, from);
	}
}
