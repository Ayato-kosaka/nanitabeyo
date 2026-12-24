import fs from "node:fs";
import path from "node:path";

jest.mock("@/constants/Env", () => ({ Env: { WEB_BASE_URL: "https://example.test" } }));

import {
	DEFAULT_SEO_BY_PUBLIC_LOCALE,
	PUBLIC_LOCALES,
	VOTE_SEO_BY_PUBLIC_LOCALE,
	resolveStaticSeoForPath,
} from "./seoLocales";

const PUBLIC_DIR = path.join(__dirname, "..", "public");

/** JPEG の枠（SOF）から縦横を読む */
function jpegSize(file: string): { width: number; height: number } {
	const bytes = fs.readFileSync(file);
	let at = 2;
	while (at < bytes.length) {
		const marker = bytes[at + 1];
		if (marker >= 0xc0 && marker <= 0xc3) {
			return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
		}
		at += 2 + bytes.readUInt16BE(at + 2);
	}
	throw new Error(`JPEG の大きさが読めません: ${file}`);
}

describe("#2194 検索結果と共有カードの文と絵", () => {
	// SeoHeadRenderer は og:image:width / height に 1200 / 630 と書く。絵が無い・大きさが違うと約束が破れる
	it.each(PUBLIC_LOCALES)("%s の共有画像があり、1200x630 である", (locale) => {
		const { image } = DEFAULT_SEO_BY_PUBLIC_LOCALE[locale];
		expect(jpegSize(path.join(PUBLIC_DIR, new URL(image).pathname))).toEqual({ width: 1200, height: 630 });
	});

	// 投票の共有は題と説明だけが投票向けで、絵はロケール既定のまま。絵の説明も絵に合わせる
	it.each(PUBLIC_LOCALES)("%s の投票の共有は、絵とその説明を既定のまま使う", (locale) => {
		const base = DEFAULT_SEO_BY_PUBLIC_LOCALE[locale];
		const vote = resolveStaticSeoForPath(locale, `/${locale}/search/dish-category-group-votes/token/vote`);
		expect(vote).toEqual({ ...base, ...VOTE_SEO_BY_PUBLIC_LOCALE[locale] });
		expect(vote.title).not.toBe(base.title);
	});

	// 気分の自由入力も AI の応答も無い（docs/product/README.md）。どの言語でも «AI» と書かない
	it.each(PUBLIC_LOCALES)("%s の文に «AI» が無い", (locale) => {
		const texts = [DEFAULT_SEO_BY_PUBLIC_LOCALE[locale], VOTE_SEO_BY_PUBLIC_LOCALE[locale]];
		expect(JSON.stringify(texts)).not.toMatch(/\bAI\b|\bIA\b|人工智能|인공지능|एआई|الذكاء الاصطناعي/);
	});
});
