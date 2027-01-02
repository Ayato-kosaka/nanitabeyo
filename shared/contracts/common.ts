/**
 * #2194 どの口でも使う形（ID・日時・ページ送り・検索の条件・エラー）。
 *
 * 【設計】日時は «その瞬間» をミリ秒の整数で送る。店の暦の日は `YYYY-MM-DD` の営業日で送り、
 * 端末の時刻帯で解釈しない。ID は画面が決めて送る（切れていた端末の送り直しで 2 件できない）。
 */
import { z } from "zod";
import { isStorableText } from "../domain/storableText";
import type { ErrorBody } from "./errors";
import { guestEmailSchema, serviceDateSchema } from "./ledger";

export const idSchema = z.string().uuid();
/** 2100 年まで。秒で送ってきた・桁を間違えた値を止める */
export const instantMsSchema = z.number().int().min(0).max(4_102_444_800_000);
/** 暦に無い日（2 月 30 日）を通さない。DB まで届くと 500 になる */
export const dateSchema = serviceDateSchema;

export { guestEmailSchema };

/** 前後の空白を除いた、空でない文字。DB に保存できない文字は断る */
export const textSchema = (max: number) => z.string().trim().min(1).max(max).refine(isStorableText, "not_storable");
/** 空欄は null にそろえる。"" と null の 2 通りを DB に残さない */
export const optionalTextSchema = (max: number) =>
	z
		.string()
		.trim()
		.max(max)
		.refine(isStorableText, "not_storable")
		.nullish()
		.transform((value) => value || null);

// ---- URL の検索の条件（値がすべて文字で届く） ----

export const queryBoolean = z.enum(["true", "false"]).transform((value) => value === "true");
export const queryInt = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
/** `?status=a,b` と `?status=a&status=b` の両方を受ける */
export const queryList = <T extends string>(values: readonly [T, ...T[]]) =>
	z
		.union([z.string(), z.array(z.string())])
		.transform((value) => [...new Set((Array.isArray(value) ? value : [value]).flatMap((part) => part.split(",")))])
		.pipe(z.array(z.enum(values)).min(1).max(values.length));

// ---- ページ送り ----

/**
 * 続きは `cursor` で取る。番号（offset）で送ると、見ている間に予約が 1 件増えただけで同じ行が 2 回出る。
 * cursor の中身はサーバーだけが知っている。画面は受け取ったものをそのまま返す。
 */
export const pageInput = z.object({
	cursor: z.string().min(1).max(500).optional(),
	limit: queryInt(1, 200).default(50),
});
export type Page<T> = {
	items: readonly T[];
	/** null なら最後まで来た */
	nextCursor: string | null;
};

// ---- 失敗の返事 ----

export type { ErrorBody };
export const errorBodySchema = z.object({
	code: z.string().min(1).max(100),
	message: z.string(),
	details: z.record(z.unknown()).optional(),
});
/** `VALIDATION_ERROR` の details。path は «guest.phone» の形 */
export type ValidationDetails = { issues: readonly { path: string; code: string; message: string }[] };
