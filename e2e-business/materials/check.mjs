// 資料の自動の検査。問題の一覧を返し、確認用の一覧画像（sheet-N.jpg）を書き出す。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { openBrowser } from "../../scripts/team/lib/browser.mjs";
import { findPrivate, findStyle, loadTerms } from "../../scripts/team/lib/text.mjs";

/** 1 本の動画の最長の秒数（acceptance-report §4） */
const VIDEO_MAX = 60;
const LEAK = /(localhost|127\.0\.0\.1|\.invalid\b)[^\s"'<]{0,40}/;
const read = (file) => JSON.parse(readFileSync(file, "utf8"));

/** 撮影に失敗した画面。原因の 1 行だけを示し、詳細は result.json と failed/ に残す */
export function findFailures(out) {
	const file = path.join(out, "result.json");
	if (!existsSync(file)) return ["撮影の結果（result.json）がありません"];
	const { suites, errors } = read(file);
	const specs = (suite) => [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(specs)];
	const line = (text = "") =>
		text
			.replace(/\u001b\[\d*m/g, "")
			.split("\n")
			.filter((row) => row.trim())
			.slice(0, 6)
			.join(" / ")
			.slice(0, 400);
	return [
		...errors.map((error) => `撮影を開始できません: ${line(error.message)}`),
		...suites
			.flatMap(specs)
			.flatMap((spec) =>
				spec.tests
					.filter((test) => test.status === "unexpected")
					.map((test) => `撮影の失敗: ${spec.title} ${test.projectName}: ${line(test.results.at(-1)?.error?.message)}`),
			),
	];
}

function findMissing(out, isStills) {
	const { chapters } = read(path.join(out, "plan.json"));
	const files = isStills
		? chapters
				.flatMap((chapter) => chapter.groups.flatMap((group) => group.shots))
				.flatMap((shot) => shot.on.map((device) => `img/${shot.id}-${device}.jpg`))
		: chapters
				.flatMap((chapter) => chapter.flows)
				.flatMap((flow) => [".mp4", ".json", "-poster.jpg"].map((end) => `video/${flow.id}${end}`));
	if (files.length === 0) return ["掲載する対象がありません"];
	return files.filter((file) => !existsSync(path.join(out, file))).map((file) => `欠落: ${file}`);
}

/** 長さ・倍速・説明の文。説明の文は動画の中に描画されるため、ここで検査する */
function findVideoProblems(out) {
	const flows = read(path.join(out, "plan.json")).chapters.flatMap((chapter) => chapter.flows);
	return flows.flatMap(({ id }) => {
		const file = path.join(out, "video", id);
		if (!existsSync(`${file}.json`) || !existsSync(`${file}.mp4`)) return [];
		const { rawSeconds, captions } = read(`${file}.json`);
		const args = ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", `${file}.mp4`];
		const seconds = Number(execFileSync("ffprobe", args, { encoding: "utf8" }));
		return [
			...(seconds > VIDEO_MAX ? [`${id}: ${VIDEO_MAX} 秒を超えています（${seconds} 秒）`] : []),
			...(Math.abs(seconds - rawSeconds / 1.5) > 0.2
				? [`${id}: 1.5 倍速ではありません（${rawSeconds} 秒 → ${seconds} 秒）`]
				: []),
			...captions.flatMap(({ text }) =>
				findStyle(text).map((hit) => `${id}: 説明の文の用語「${hit.word}」→ ${hit.use}`),
			),
		];
	});
}

/** 資料を 3 つの幅で開き、はみ出し・画像・リンク・外部への通信・絞り込み・拡大の表示を確認する */
async function findPageProblems(browser, file) {
	const found = [];
	const html = readFileSync(file, "utf8");
	const leak = html.match(LEAK);
	if (leak) found.push(`実行時の URL: ${leak[0]}`);
	for (const width of [1440, 390, 320]) {
		const page = await browser.newPage({ viewport: { width, height: 844 } });
		page.on("request", (request) => {
			if (!/^(file|data|blob):/.test(request.url())) found.push(`外部への通信: ${request.url()}`);
		});
		page.on("pageerror", (error) => found.push(`スクリプトの例外: ${error.message}`));
		await page.goto(pathToFileURL(file).href);
		const problems = await page.evaluate(async () => {
			const { scrollWidth, clientWidth } = document.documentElement;
			for (const image of document.images) image.loading = "eager";
			const shown = [...document.images].filter((image) => !image.closest("dialog"));
			await Promise.allSettled(shown.map((image) => image.decode()));
			const links = [...document.querySelectorAll('a[href^="#"]')].map((link) => link.getAttribute("href"));
			return [
				...(scrollWidth > clientWidth ? [`横のはみ出し ${scrollWidth - clientWidth}px`] : []),
				// 同じ画像を幅ごとに繰り返し報告しない
				...shown
					.filter((image) => innerWidth === 1440 && !image.naturalWidth)
					.map((image) => `表示できない画像 ${image.getAttribute("src")}`),
				...links.filter((link) => !document.getElementById(link.slice(1))).map((link) => `移動先の無いリンク ${link}`),
			];
		});
		const last = page.locator(".filter button").last();
		await last.click();
		if ((await page.locator(".ch:visible").count()) !== 1) problems.push("絞り込みが動作していません");
		const shot = page.locator(".shot:visible").first();
		if (await shot.count()) {
			await shot.click();
			if (!(await page.locator("dialog img").evaluate((image) => image.src.endsWith(".jpg")))) {
				problems.push("画像の拡大が動作していません");
			}
			await page.locator("dialog [data-a=close]").click();
		}
		if (width === 1440) {
			await page.locator(".filter button").first().click();
			const text = await page.evaluate(() => document.body.innerText);
			for (const hit of findStyle(text)) problems.push(`用語「${hit.word}」→ ${hit.use}`);
			for (const hit of findPrivate(text, loadTerms()))
				problems.push(`公開しない内容（${hit.kind}）: ${hit.line} 行目`);
		}
		found.push(...problems.map((problem) => `幅 ${width}px: ${problem}`));
		await page.close();
	}
	return found.map((problem) => `${path.basename(file)} ${problem}`);
}

/** 画像を番号付きで並べた一覧画像。担当者と AI は、個別の画像ではなくこの画像を確認する */
async function drawSheets(browser, out) {
	const shots = read(path.join(out, "plan.json"))
		.chapters.flatMap((chapter) => chapter.groups.flatMap((group) => group.shots))
		.flatMap((shot) => shot.on.map((device) => ({ name: `${shot.id}-${device}`, device })))
		.filter(({ name }) => existsSync(path.join(out, "img", `${name}.jpg`)));
	const sheets = [];
	for (const [device, columns, size] of [
		["pc", 4, 12],
		["phone", 8, 16],
	]) {
		const list = shots.filter((shot) => shot.device === device);
		for (let at = 0; at < list.length; at += size) {
			const cells = list
				.slice(at, at + size)
				.map(
					({ name }) =>
						`<figure><figcaption>${name}</figcaption><img src="${pathToFileURL(path.join(out, "img", `${name}.jpg`)).href}"></figure>`,
				);
			const page = await browser.newPage({ viewport: { width: 1560, height: 400 } });
			// file: の画像を読み込むため、資料と同じ場所の文書として開く
			await page.goto(pathToFileURL(path.join(out, "index.html")).href);
			await page.evaluate(
				async ([body, count]) => {
					document.head.innerHTML = `<style>body{margin:8px;display:grid;grid-template-columns:repeat(${count},1fr);gap:8px;background:#94a3b8;font:700 13px sans-serif}figure{margin:0}img{width:100%;display:block}</style>`;
					document.body.innerHTML = body;
					await Promise.all([...document.images].map((image) => image.decode()));
				},
				[cells.join(""), Math.min(columns, Math.max(2, list.length))],
			);
			const file = path.join(out, `sheet-${sheets.length + 1}.jpg`);
			await page.screenshot({ path: file, type: "jpeg", quality: 80, fullPage: true });
			await page.close();
			sheets.push(file);
		}
	}
	return sheets;
}

/** files は、種類（stills・videos）ごとの資料の HTML */
export async function check(out, files) {
	const problems = [];
	const sheets = [];
	const browser = await openBrowser();
	try {
		for (const [kind, file] of Object.entries(files)) {
			const isStills = kind === "stills";
			problems.push(...findMissing(out, isStills), ...(await findPageProblems(browser, file)));
			if (isStills) sheets.push(...(await drawSheets(browser, out)));
			else {
				problems.push(...findVideoProblems(out));
				const flows = read(path.join(out, "plan.json")).chapters.flatMap((chapter) => chapter.flows);
				sheets.push(...flows.map((flow) => path.join(out, "video", `${flow.id}-sheet.jpg`)).filter(existsSync));
			}
		}
	} finally {
		await browser.close();
	}
	return { problems, sheets };
}
