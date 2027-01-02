/**
 * #2197 コース（予約と一緒に選ぶ商品）の入出力。
 *
 * 【設計】
 * - 予約の空きの計算が読む `booking.courses` をそのまま直す。店の画面のための別の表は持たない。
 * - 事前決済の要否はここに持たない。決済の規則（`payments.reservation_policies`）が正で、
 *   このコースに当たる規則を読んで見せるだけにする。2 か所で決めると、客への案内と請求がずれる。
 */
import { z } from "zod";
import type { PolicyKind } from "../domain/cancellationFee";
import type { Translations } from "../domain/menu";
import type { StoreImage } from "../domain/storeImage";
import { dateSchema, idSchema, optionalTextSchema, textSchema } from "./common";
import { orderInput, translationsSchema } from "./menus";

export const MAX_COURSE_IMAGES = 5;

export type StoreCourse = {
	id: string;
	name: string;
	description: string | null;
	/** 税込・サービス料抜き。null は «値段はお店で» */
	priceAmount: number | null;
	priceCurrency: string;
	priceUnit: "person" | "group";
	/** null なら、受付の規則の «人数ごとの滞在» を使う */
	durationMinutes: number | null;
	minParty: number;
	maxParty: number;
	/** 来店の何分前まで */
	leadMinutes: number;
	/** 何日前の何時まで（cutoffMinute は 0 時からの分。null はその日の終わりまで） */
	cutoffDays: number | null;
	cutoffMinute: number | null;
	/** 1 日に売る数（人数ぶん） */
	dailyLimit: number | null;
	/** 0 = 日曜。空なら毎日 */
	daysOfWeek: readonly number[];
	availableFrom: string | null;
	availableUntil: string | null;
	servicePeriodIds: readonly string[];
	seatTypeIds: readonly string[];
	images: readonly StoreImage[];
	translations: Translations;
	/** ネット予約で選べるか */
	isWebVisible: boolean;
	/** false は «止めている»。入っている予約はそのまま */
	isActive: boolean;
	sortOrder: number;
	lockNo: number;
	/** これから来る予約のうち、このコースが入っている組数 */
	upcomingCount: number;
	/** このコースが先に表示される料理の名前。コースの名前と説明文から判定する（店舗の入力は無い） */
	dishNames: readonly string[];
	/** このコースの予約に当たる決済の規則。無ければ null */
	payment: { name: string; kind: PolicyKind; isConditional: boolean } | null;
};
/** `GET courses` */
export type CourseList = {
	courses: readonly StoreCourse[];
	servicePeriods: readonly { id: string; name: string; startMinute: number; endMinute: number }[];
	seatTypes: readonly { id: string; name: string }[];
};

const courseFields = z.object({
	name: textSchema(100),
	description: optionalTextSchema(2000),
	priceAmount: z.number().int().min(0).max(9_999_999).nullable(),
	priceUnit: z.enum(["person", "group"]),
	durationMinutes: z.number().int().min(15).max(720).nullable(),
	minParty: z.number().int().min(1).max(999),
	maxParty: z.number().int().min(1).max(999),
	leadMinutes: z.number().int().min(0).max(43_200),
	cutoffDays: z.number().int().min(0).max(60).nullable(),
	cutoffMinute: z.number().int().min(0).max(1440).nullable(),
	dailyLimit: z.number().int().min(1).max(9999).nullable(),
	daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7),
	availableFrom: dateSchema.nullable(),
	availableUntil: dateSchema.nullable(),
	servicePeriodIds: z.array(idSchema).max(50),
	seatTypeIds: z.array(idSchema).max(50),
	imagePaths: z.array(z.string().max(300)).max(MAX_COURSE_IMAGES),
	translations: translationsSchema,
	isWebVisible: z.boolean(),
	isActive: z.boolean(),
});
type CourseFields = Partial<z.output<typeof courseFields>>;
/** 直した後の姿で確かめる。片方だけ直したときも、画面と API が同じ所を «直してください» と言う */
export function courseProblems(course: CourseFields): { path: keyof CourseFields; message: string }[] {
	const { minParty, maxParty, availableFrom: from, availableUntil: until, cutoffDays, cutoffMinute } = course;
	return [
		...(minParty !== undefined && maxParty !== undefined && minParty > maxParty
			? [{ path: "maxParty" as const, message: "party_order" }]
			: []),
		...(from && until && from > until ? [{ path: "availableUntil" as const, message: "date_order" }] : []),
		...(typeof cutoffMinute === "number" && typeof cutoffDays !== "number"
			? [{ path: "cutoffDays" as const, message: "cutoff_incomplete" }]
			: []),
	];
}
const checked = (course: CourseFields, ctx: z.RefinementCtx) =>
	courseProblems(course).forEach(({ path, message }) => ctx.addIssue({ code: "custom", path: [path], message }));

/** `POST courses`。省いた項目は «だれでも・いつでも» になる */
export const createCourseInput = courseFields
	.partial()
	.required({ name: true })
	.extend({ id: idSchema })
	.superRefine(checked);
export type CreateCourseInput = z.input<typeof createCourseInput>;
/** `PATCH courses/:courseId` */
export const updateCourseInput = courseFields.partial().extend({ lockNo: z.number().int().min(0) });
export type UpdateCourseInput = z.input<typeof updateCourseInput>;
export const courseOrderInput = orderInput;
