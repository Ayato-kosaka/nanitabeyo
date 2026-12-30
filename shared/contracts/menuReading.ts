/**
 * #2197 メニュー表の写真からの読み取りと、自動翻訳の入出力。
 *
 * 【設計】
 * - 写真は 1 枚ずつ送り、1 枚ずつ結果が返る。10 枚をまとめて送ると、1 枚の失敗で全部がやり直しになる。
 * - 送った写真は保存しない。読み取りの結果もサーバーには残らず、店舗が確認した料理だけを
 *   `POST menu-items` で非公開の料理として登録する。
 * - 翻訳は 1 回に 20 件まで。画面が `remaining` が 0 になるまで呼び、進み具合を見せる。
 */
import { z } from "zod";
import { MENU_LANGUAGES, type TaxToday, type Translations } from "../domain/menu";
import type { ReadPage } from "../domain/menuReading";
import { queryInt, textSchema } from "./common";
import type { ImageWarning } from "./storeMedia";

/** 1 回の読み取りで選べる写真の数 */
export const MAX_READING_PHOTOS = 10;
/** 1 店舗が 1 日に読み取れる写真の数 */
export const MAX_READINGS_PER_DAY = 100;
/** 1 店舗が 1 日に翻訳を実行できる回数 */
export const MAX_TRANSLATIONS_PER_DAY = 300;
/** 1 回の翻訳で扱う数 */
export const TRANSLATIONS_PER_REQUEST = 20;

/** `POST menu-readings?page=`（本文は画像） */
export const readMenuQuery = z.object({ page: queryInt(0, MAX_READING_PHOTOS - 1).default(0) });
export type MenuReading = {
	reading: ReadPage;
	/** 税抜と税込が並んで書かれているときの検算に使う、今日の税率 */
	tax: TaxToday;
	warnings: readonly ImageWarning[];
	/** 読み取りの接続先が無く、見本の結果を返した */
	isSample: boolean;
};

const languagesSchema = z
	.array(z.enum(MENU_LANGUAGES))
	.min(1)
	.max(MENU_LANGUAGES.length)
	.transform((languages) => [...new Set(languages)]);
/** `POST menu-items/translations`。公開中の料理と見出しから順に翻訳する。店舗が入力した言語は変えない */
export const translateMenuInput = z.object({ languages: languagesSchema });
export type TranslateMenuResult = {
	/** 今回翻訳した数（見出しと料理の合計） */
	translated: number;
	/** まだ翻訳の無い数 */
	remaining: number;
	isSample: boolean;
};
/** `POST translations`。保存せず、下書きだけを返す（入力中の料理・コース・お知らせ） */
export const draftTranslationInput = z.object({
	languages: languagesSchema,
	name: textSchema(200),
	description: z.string().trim().max(2000).nullish(),
});
export type DraftTranslation = { translations: Translations; isSample: boolean };
