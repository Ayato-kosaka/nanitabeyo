// 撮影の結果（plan.json・img/・video/）から、資料の HTML を生成する。外部の書体・スクリプト・画像は使用しない。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const esc = (text) => String(text).replace(/[&<>"]/g, (char) => ESCAPES[char]);
const asset = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const DEVICE = { pc: "PC", phone: "スマートフォン" };
const SIZE = { pc: [1800, 1125], phone: [780, 1688] };
const no = (chapter, item) => `${chapter + 1}-${String(item + 1).padStart(2, "0")}`;
const list = (items, render) => items.map(render).join("");
const table = (head, rows) =>
	`<table class="plain"><thead><tr>${list(head, (name) => `<th scope="col">${name}</th>`)}</tr></thead><tbody>${list(rows, (row) => `<tr>${list(row, (cell) => `<td>${esc(cell)}</td>`)}</tr>`)}</tbody></table>`;

/** 選択すると拡大する画像 */
const picture = ({ src, w, h, title, note, text, kind }) => {
	const alt = esc(`${title}（${note}）`);
	return `<button type="button" class="shot ${kind}" data-title="${alt}" data-text="${esc(text)}" aria-label="${alt}を拡大する"><img src="${src}" width="${w}" height="${h}" alt="${alt}" loading="lazy"></button>`;
};
const caption = (number, item) =>
	`<figcaption><h4><span class="num">${number}</span>${esc(item.title)}</h4><p>${esc(item.text)}</p></figcaption>`;

function stillGroups(chapter, at) {
	let count = 0;
	return list(chapter.groups, (group) => {
		const figures = list(group.shots, (shot) => {
			const number = no(at, count++);
			const shots = list(shot.on, (kind) => {
				const [w, h] = SIZE[kind];
				const title = `${number} ${shot.title}`;
				return picture({ src: `img/${shot.id}-${kind}.jpg`, w, h, title, note: DEVICE[kind], text: shot.text, kind });
			});
			return `<figure id="${shot.id}" class="${shot.on.includes("pc") ? "wide" : "tall"}"><div class="shots">${shots}</div>${caption(number, shot)}</figure>`;
		});
		return `<section class="grp"><h3>${esc(group.title)}<span>${group.shots.length}画面</span></h3><div class="grid">${figures}</div></section>`;
	});
}

function clips(chapter, at, out) {
	return list(chapter.flows, (flow, index) => {
		const file = path.join(out, "video", `${flow.id}.json`);
		// 録画に失敗した場面は、検査（check.mjs）が欠落として報告する
		if (!existsSync(file)) return "";
		const { w, h, seconds, stills } = JSON.parse(readFileSync(file, "utf8"));
		const title = `${no(at, index)} ${flow.title}`;
		const points = list(
			stills,
			(still) =>
				`<figure>${picture({ ...still, src: `video/${still.file}`, title, note: "要点", kind: flow.device })}<figcaption><p>${esc(still.text)}</p></figcaption></figure>`,
		);
		return `<figure id="${flow.id}" class="clip ${flow.device}"><figcaption><h4><span class="num">${no(at, index)}</span>${esc(flow.title)}<small>${Math.round(seconds)}秒</small></h4><p>${esc(flow.text)}</p></figcaption><video controls playsinline preload="none" poster="video/${flow.id}-poster.jpg" width="${w}" height="${h}" src="video/${flow.id}.mp4" aria-label="${esc(title)}の操作動画"></video><div class="points">${points}</div></figure>`;
	});
}

/** 業務の段階とフロントエンドの対応。幅の広い画面では表、狭い画面では段階ごとの一覧で表示する */
function flowChart(stages, chapters) {
	const linksOf = (chapter, stage) =>
		chapter.groups.flatMap((group) => group.shots).filter((shot) => shot.stage === stage);
	const used = stages.filter((stage) => chapters.some((chapter) => linksOf(chapter, stage).length > 0));
	if (used.length === 0) return "";
	const link = (chapter, shot) => `<a href="#${shot.id}" style="--c:${chapter.color}">${esc(shot.title)}</a>`;
	const rows = list(
		chapters,
		(chapter) =>
			`<tr><th scope="row" style="--c:${chapter.color}">${esc(chapter.name)}</th>${list(used, (stage) => `<td>${list(linksOf(chapter, stage), (shot) => link(chapter, shot))}</td>`)}</tr>`,
	);
	const narrow = list(
		used,
		(stage) =>
			`<li><b>${stage}</b><div>${list(chapters, (chapter) => list(linksOf(chapter, stage), (shot) => link(chapter, shot)))}</div></li>`,
	);
	return `<section><h2>業務の流れ</h2><p class="note">画面名を選択すると、該当する画像へ移動する。</p><table class="flow"><thead><tr><th scope="col">フロントエンド</th>${list(used, (stage, i) => `<th scope="col"><small>${i + 1}</small>${stage}</th>`)}</tr></thead><tbody>${rows}</tbody></table><ol class="flowm">${narrow}</ol></section>`;
}

/** kind は stills（画面キャプチャ資料）または videos（操作動画集） */
export function buildPage(out, kind, version) {
	const plan = JSON.parse(readFileSync(path.join(out, "plan.json"), "utf8"));
	const isStills = kind === "stills";
	const items = (chapter) => (isStills ? chapter.groups.flatMap((group) => group.shots) : chapter.flows);
	const chapters = plan.chapters
		.map((chapter) => ({ ...chapter, groups: chapter.groups.filter((group) => group.shots.length > 0) }))
		.filter((chapter) => items(chapter).length > 0);
	const name = isStills ? "画面キャプチャ資料" : "操作動画集";
	const unit = isStills ? "画面" : "本";
	const total = chapters.reduce((sum, chapter) => sum + items(chapter).length, 0);
	const filters = list(
		chapters,
		(chapter) =>
			`<button type="button" aria-pressed="false" data-f="${chapter.key}" style="--c:${chapter.color}"><i></i>${esc(chapter.name)}</button>`,
	);
	const rows = list(
		chapters,
		(chapter, i) =>
			`<tr style="--c:${chapter.color}"><th scope="row"><a href="#ch-${chapter.key}"><i></i>${i + 1}. ${esc(chapter.name)}</a></th><td>${esc(chapter.users)}</td><td class="r">${items(chapter).length}${unit}</td></tr>`,
	);
	const body = list(
		chapters,
		(chapter, i) =>
			`<section class="ch" id="ch-${chapter.key}" data-ch="${chapter.key}" style="--c:${chapter.color};--t:${chapter.tint}"><div class="band"><h2>${i + 1}. ${esc(chapter.name)}</h2><span>${items(chapter).length}${unit}</span></div><div class="in"><p class="lead">${esc(chapter.lead)}</p>${isStills ? stillGroups(chapter, i) : clips(chapter, i, out)}</div></section>`,
	);
	// 掲載する画面が無い章も含める。掲載しない画面だけの章を、漏れと区別できなくしないため
	const omitted = plan.chapters.flatMap((chapter) =>
		chapter.omitted.map((item) => [`${chapter.name}: ${item.title}`, item.count, item.reason]),
	);
	const counts = plan.counts[kind];
	const scope = [
		counts.limited > 0 && `第三者が閲覧できる${unit}に限定したため、${counts.limited} ${unit}を除いた。`,
		counts.unselected > 0 && `掲載する${unit}を指定したため、${counts.unselected} ${unit}を除いた。`,
		isStills &&
			`ほかの ${omitted.reduce((sum, [, count]) => sum + count, 0)} 画面は、理由とともに末尾の「掲載していない画面」に記載する。`,
	].filter(Boolean);
	const html = `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>なに食べよ ${name}</title><style>${asset("page.css")}</style></head><body>
<header class="top"><p class="note">${plan.isPublicOnly ? "" : "社外秘　"}${version.date}</p><h1>なに食べよ ${name}</h1>
<p>登録済みの ${counts.all} ${unit}のうち、フロントエンド ${chapters.length} 件の ${total} ${unit}を掲載する。${scope.join("")}氏名・店舗・電話番号・金額は、すべて架空の値である。${isStills ? "" : "動画は 1.5 倍速で、音声は無い。"}</p><p class="note">撮影した版: ${version.commit}（${version.state}）</p></header>
<nav class="filter" aria-label="フロントエンドの絞り込み"><div><button type="button" aria-pressed="true" data-f="all">すべて</button>${filters}</div></nav>
<main><div class="intro" data-intro><section><h2>フロントエンドの一覧</h2><table class="list"><thead><tr><th scope="col">フロントエンド</th><th scope="col">利用する人</th><th scope="col" class="r">掲載数</th></tr></thead><tbody>${rows}</tbody></table></section>${isStills ? flowChart(plan.stages, chapters) : ""}</div>
${body}
${isStills && omitted.length > 0 ? `<div class="intro" data-intro><section><h2>掲載していない画面</h2>${table(["画面", "件数", "理由"], omitted)}</section></div>` : ""}</main>
<dialog aria-label="画像の拡大表示"><div class="bar"><p><b></b><span></span></p><div><button type="button" data-a="prev">前の画像</button><button type="button" data-a="next">次の画像</button><button type="button" data-a="close">閉じる</button></div></div><div class="big" tabindex="0"><img alt="" width="1" height="1"></div></dialog>
<script>${asset("page.js")}</script></body></html>
`;
	const file = path.join(out, isStills ? "index.html" : "videos.html");
	writeFileSync(file, html);
	return file;
}
