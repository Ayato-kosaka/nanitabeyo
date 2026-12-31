/**
 * #2197 お知らせ（店向け）の入出力。
 *
 * 【設計】終了日時を必ず持つ。«年末年始の休業» が春まで残ると、店のページ全体が信用されなくなる。
 * 延ばすのは終了日時を変えるだけで、過ぎたものは何もしなくても客から見えなくなる。
 */
import { z } from "zod";
import type { MenuLanguage } from "../domain/menu";
import { MENU_LANGUAGES } from "../domain/menu";
import type { StoreImage } from "../domain/storeImage";
import { isStorableText } from "../domain/storableText";
import { idSchema, instantMsSchema, optionalTextSchema, textSchema } from "./common";

export const NEWS_TITLE_MAX = 60;
export const NEWS_BODY_MAX = 1000;
/** 終了日時の初期値（開始から） */
export const NEWS_DEFAULT_DAYS = 30;
/** 掲載できる長さ */
export const NEWS_MAX_DAYS = 366;
/** 1 店のお知らせの数 */
export const MAX_NEWS_ROWS = 200;

export type NewsTranslation = { title?: string; body?: string; isDraft?: boolean };
export type NewsTranslations = Partial<Record<MenuLanguage, NewsTranslation>>;
export const NEWS_STATUSES = ["showing", "scheduled", "hidden", "ended"] as const;
export type NewsStatus = (typeof NEWS_STATUSES)[number];
export function newsStatusOf(
	news: { isPublished: boolean; startsMs: number; endsMs: number },
	nowMs: number,
): NewsStatus {
	if (news.endsMs <= nowMs) return "ended";
	if (!news.isPublished) return "hidden";
	return news.startsMs > nowMs ? "scheduled" : "showing";
}

export type StoreNews = {
	id: string;
	title: string;
	body: string | null;
	image: StoreImage | null;
	translations: NewsTranslations;
	showsOnBooking: boolean;
	startsMs: number;
	endsMs: number;
	isPublished: boolean;
	updatedMs: number;
	lockNo: number;
};
/** `GET news`。新しい順 */
export type NewsList = { news: readonly StoreNews[]; canPublish: boolean; isLinked: boolean };

const translationsSchema = z
	.object(
		Object.fromEntries(
			MENU_LANGUAGES.map((language) => [
				language,
				z
					.object({
						title: z.string().trim().max(200).refine(isStorableText, "not_storable").optional(),
						body: z.string().trim().max(3000).refine(isStorableText, "not_storable").optional(),
						isDraft: z.boolean().optional(),
					})
					.strict()
					.optional(),
			]),
		),
	)
	.strict()
	.transform((value) => {
		const kept: NewsTranslations = {};
		for (const language of MENU_LANGUAGES) {
			const { title, body, isDraft } = (value as NewsTranslations)[language] ?? {};
			if (title || body)
				kept[language] = { ...(title ? { title } : {}), ...(body ? { body } : {}), ...(isDraft ? { isDraft } : {}) };
		}
		return kept;
	});
const fields = z.object({
	title: textSchema(NEWS_TITLE_MAX),
	body: optionalTextSchema(NEWS_BODY_MAX),
	/** `POST media/images` が返した path */
	imagePath: z.string().max(300).nullable(),
	translations: translationsSchema,
	showsOnBooking: z.boolean(),
	startsMs: instantMsSchema,
	endsMs: instantMsSchema,
	isPublished: z.boolean(),
});
const checkRange = ({ startsMs, endsMs }: { startsMs?: number; endsMs?: number }, ctx: z.RefinementCtx) => {
	if ((startsMs === undefined) !== (endsMs === undefined))
		ctx.addIssue({ code: "custom", path: ["endsMs"], message: "range_incomplete" });
	if (startsMs === undefined || endsMs === undefined) return;
	if (startsMs >= endsMs) ctx.addIssue({ code: "custom", path: ["endsMs"], message: "range_order" });
	else if (endsMs - startsMs > NEWS_MAX_DAYS * 86_400_000)
		ctx.addIssue({ code: "custom", path: ["endsMs"], message: "range_too_long" });
};
/** `POST news`。同じ id の送り直しで 2 件にしない */
export const createNewsInput = fields
	.partial({ body: true, imagePath: true, translations: true, showsOnBooking: true, isPublished: true })
	.extend({ id: idSchema })
	.superRefine(checkRange);
export type CreateNewsInput = z.input<typeof createNewsInput>;
/** `PATCH news/:newsId` */
export const updateNewsInput = fields
	.partial()
	.extend({ lockNo: z.number().int().min(0) })
	.superRefine(checkRange);
export type UpdateNewsInput = z.input<typeof updateNewsInput>;
