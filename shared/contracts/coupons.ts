/**
 * #2194 クーポンの API の入出力。規則の正本は shared/domain/coupon.ts。
 *
 * 【設計】
 * - 1 回の予約に 1 枚。使った記録は予約の確定と同じトランザクションで書き、来店・取り消しに台帳から追従する。
 * - 一般向けへ出すのは、店のページ・予約の画面・料理を選んだあとの店の一覧だけ。検索と並び順は読まない。
 */
import { z } from "zod";
import {
	COUPON_AUDIENCES,
	COUPON_BENEFITS,
	COUPON_USE_STATES,
	type CouponRefusal,
	type CouponRejection,
	type CouponUseState,
} from "../domain/coupon";
import type { ReservationStatus } from "../domain/reservationStatus";
import { dateSchema, idSchema, type Page, pageInput, textSchema } from "./common";

const money = z.number().int().min(0).max(100_000_000);
const fields = {
	title: textSchema(60),
	benefitKind: z.enum(COUPON_BENEFITS),
	/** item: その品のふだんの値段（税込）/ amount_off: 引く額 */
	benefitMinor: money.min(1).nullable(),
	percentBp: z.number().int().min(1).max(10_000).nullable(),
	/** 使える最低の会計（税込）。0 は条件なし */
	minSpendMinor: money,
	perPartyLimit: z.number().int().min(1).max(20),
	audience: z.enum(COUPON_AUDIENCES),
	/** 同じ人が次に使えるまでの日数。0 は毎回使える */
	reuseDays: z.number().int().min(0).max(3650),
	validFrom: dateSchema,
	validUntil: dateSchema,
};
/** `POST .../coupons`。規則に合わなければ 422 `COUPON_INVALID`（details.problems に全部入る） */
export const createCouponInput = z.object({ id: idSchema, ...fields });
export type CreateCouponInput = z.input<typeof createCouponInput>;
/** `PUT .../coupons/:id`。予約に付いたことのあるクーポンは、終了日を延ばすことだけができる（ほかは 409 `COUPON_IN_USE`） */
export const updateCouponInput = z.object({ lockNo: z.number().int().min(0), ...fields });
export type UpdateCouponInput = z.input<typeof updateCouponInput>;
/** `PUT .../coupons/:id/active` */
export const couponActiveInput = z.object({ isActive: z.boolean() });

export const COUPON_STATES = ["active", "scheduled", "stopped", "ended"] as const;
export type CouponState = (typeof COUPON_STATES)[number];

type Benefit = {
	id: string;
	title: string;
	benefitKind: (typeof COUPON_BENEFITS)[number];
	benefitMinor: number | null;
	percentBp: number | null;
	currency: string;
	minSpendMinor: number;
	perPartyLimit: number;
	audience: (typeof COUPON_AUDIENCES)[number];
	reuseDays: number;
	validFrom: string;
	validUntil: string;
};
export type CouponView = Benefit & {
	state: CouponState;
	/** これから来店する予約に付いている数・使われた数 */
	reservedCount: number;
	usedCount: number;
	/** 予約に付いたことがあるか。あれば条件を変えられない（予約した客との約束が変わるため） */
	isLocked: boolean;
	createdMs: number;
	lockNo: number;
};
/** `GET .../coupons`。使えるもの・始まる前・停止・終了の順 */
export type CouponList = {
	coupons: readonly CouponView[];
	currency: string;
	today: string;
	/** 店舗の確認が済んでいて、客のアプリに出るか */
	isShownToGuests: boolean;
	/** ネット予約を受けているか。クーポンは予約のときに選ぶので、止めている間は出ない */
	isWebOpen: boolean;
};

export type CouponUseView = {
	id: string;
	couponId: string;
	title: string;
	state: CouponUseState;
	/** 使われなかった理由 */
	reason: CouponRejection | null;
	reservationId: string;
	reservationCode: string;
	reservationStatus: ReservationStatus;
	/** 客の名前。reservation:read の人だけが開ける画面なので、そのまま出す */
	guestName: string | null;
	partySize: number;
	startMs: number;
	billMinor: number | null;
	currency: string;
	minSpendMinor: number;
};
/** `GET .../coupon-uses`。来店日の新しい順。state=check で確かめ待ちだけ */
export const couponUsesInput = pageInput.extend({
	couponId: idSchema.optional(),
	state: z.enum(COUPON_USE_STATES).optional(),
});
export type CouponUses = Page<CouponUseView> & { checkCount: number };
/** `POST .../coupon-uses/:id/check`。使ったかどうかを店舗が決める */
export const checkCouponUseInput = z.object({ isUsed: z.boolean() });

// ---- 一般向け ----

/** `GET /v1/restaurants/:key/coupons`。期間が終わっていないもの（始まる前のものも入る）。ネット予約を止めている店は空 */
export type PublicCoupon = Benefit;
export type PublicCouponList = { items: readonly PublicCoupon[] };
/** `GET /v1/coupons/restaurants?ids=a,b`。料理を選んだあとの一覧に特典を表示する店舗。1 店舗につき 1 件。必ず 200 */
export const couponRestaurantsInput = z.object({
	ids: z
		.string()
		.max(2000)
		.transform((text) => [...new Set(text.split(",").filter(Boolean))])
		.pipe(z.array(idSchema).max(50)),
});
export type CouponRestaurants = {
	items: readonly ({ restaurantId: string } & Pick<
		Benefit,
		"id" | "title" | "benefitKind" | "benefitMinor" | "percentBp" | "currency" | "minSpendMinor" | "audience"
	>)[];
};
/** 予約の確定で断ったときの 409 `COUPON_NOT_USABLE` の details。予約はまだ確定していない */
export type CouponRefusalDetails = { reason: CouponRefusal };
/**
 * 予約に付いているクーポン。客は `GET /v1/booking/:token/coupon`、
 * 店舗は `GET .../reservations/:reservationId/coupon`。どちらも、無ければ `{ coupon: null }`
 */
export type AttachedCoupon = Benefit & { state: CouponUseState; reason: CouponRejection | null; useId: string };
export type ReservationCoupon = { coupon: AttachedCoupon | null };
