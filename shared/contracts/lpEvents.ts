/**
 * #2194 紹介サイト（一般向け・店舗向け）の計測。ログインしていない閲覧者のブラウザーから送る。
 *
 * 【設計】だれが閲覧したかは記録しない。visitId は 1 回のページ表示ごとに作り、端末には保存しない。
 * 値はすべて、こちらで決めた短い名前と数だけにする。自由な文字を受けると、フォームに入力した
 * 個人の情報や、第三者が作った文が記録に入りうる。
 */
import { z } from "zod";
import { idSchema } from "./common";

export const LP_EVENT_NAMES = [
	"view",
	"section_view",
	"cta_click",
	"store_click",
	"web_click",
	"language_click",
	"other_site_click",
	"faq_open",
	"demo_action",
	"form_start",
	"form_error",
	"lead_submit",
	"web_vitals",
] as const;
export type LpEventName = (typeof LP_EVENT_NAMES)[number];

/** ページの中の場所・押したもの・項目の名前 */
const keySchema = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
/** 広告の URL に付ける utm_*。想定しない文字が入っていれば、その項目だけを捨てる */
const utmSchema = z
	.string()
	.regex(/^[\w.-]{1,60}$/)
	.optional()
	.catch(undefined);

/** `POST /v1/lp/events` */
export const lpEventsInput = z.object({
	site: z.enum(["consumer", "business"]),
	visitId: idSchema,
	/** 検索語を含みうるため、? より後ろは送らない */
	path: z.string().regex(/^\/[a-z0-9/-]{0,60}$/),
	language: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/),
	viewport: z.enum(["phone", "tablet", "pc"]),
	referrerHost: z
		.string()
		.regex(/^[a-z0-9.:-]{1,100}$/)
		.nullish()
		.catch(null),
	utm: z.object({ source: utmSchema, medium: utmSchema, campaign: utmSchema }).default({}),
	events: z
		.array(
			z.object({
				name: z.enum(LP_EVENT_NAMES),
				/** ページを開いてからの時間 */
				atMs: z.number().int().min(0).max(86_400_000),
				/** 押したもの・開いた質問・誤りのあった項目 */
				id: keySchema.optional(),
				section: keySchema.optional(),
				/** 表示の速さ。CLS は 1,000 倍した整数 */
				lcpMs: z.number().int().min(0).max(600_000).optional(),
				inpMs: z.number().int().min(0).max(600_000).optional(),
				clsMilli: z.number().int().min(0).max(100_000).optional(),
			}),
		)
		.min(1)
		.max(20),
});
export type LpEventsInput = z.input<typeof lpEventsInput>;
