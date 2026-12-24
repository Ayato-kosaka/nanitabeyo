/**
 * #2194 予約の一覧・詳細・空席（店向け）と、客が予約する口（客向け）の入出力。
 *
 * 【設計】
 * - 店の予約の作成・変更・状態の操作は、すべて `ledger.ts` の `POST .../mutations` に台帳の操作として送る。
 *   ここに «店の人の作成» の口は無い。入口が 2 つあると、履歴・取り消し・オフラインの扱いがずれる。
 * - 客の口は、台帳の中の事情（卓・ほかの予約・断った細かい理由）を返さない。
 */
import { z } from "zod";
import type { CancelPreview } from "../domain/cancellationFee";
import type { ShortStay } from "../domain/availability";
import {
	RESERVATION_SOURCES,
	type CourseLine,
	type LedgerEvent,
	type Reservation,
	type ReservationPaymentStatus,
	type SeatAssignment,
} from "../domain/ledger/types";
import { RESERVATION_STATUSES, type ReservationStatus } from "../domain/reservationStatus";
import { addDays } from "../domain/serviceDate";
import {
	dateSchema,
	idSchema,
	instantMsSchema,
	optionalTextSchema,
	pageInput,
	queryBoolean,
	queryInt,
	queryList,
	textSchema,
	type Page,
} from "./common";
import type { GuestReason } from "./errors";
import { ledgerCommandSchema } from "./ledger";

// 長さ・範囲は台帳の操作と同じ定義から取る（DB の CHECK と合わせる場所を 1 つにする）
const fields = ledgerCommandSchema.options[1].shape.changes.shape;

const isWithin = (from: string, to: string, days: number) => from <= to && to <= addDays(from, days);
const rangeProblem = { message: "date_range", path: ["to"] };

// ==== 店向け ====

/** `GET /v1/business/stores/:storeId/reservations`。その日の台帳は snapshot を使う。ここは日をまたぐ検索 */
export const reservationListInput = pageInput
	.extend({
		from: dateSchema,
		to: dateSchema,
		status: queryList(RESERVATION_STATUSES).optional(),
		source: queryList(RESERVATION_SOURCES).optional(),
		/** 氏名・電話の一部・予約の番号 */
		q: textSchema(100).optional(),
		guestId: idSchema.optional(),
		unassigned: queryBoolean.optional(),
		order: z.enum(["start_asc", "start_desc", "created_desc"]).default("start_asc"),
	})
	.refine((input) => isWithin(input.from, input.to, 366), rangeProblem);
export type ReservationListInput = z.output<typeof reservationListInput>;

export type ReservationListItem = Pick<
	Reservation,
	| "id"
	| "code"
	| "status"
	| "partySize"
	| "childCount"
	| "startMs"
	| "endMs"
	| "serviceDate"
	| "source"
	| "sourceMedia"
	| "guestId"
	| "guestName"
	| "guestPhoneE164"
	| "allergies"
	| "occasion"
	| "tags"
	| "isPrivateHire"
	| "isUnassigned"
	| "paymentStatus"
	| "createdMs"
> & {
	/** その日の台帳を開いていなくても読めるように、名前まで付ける */
	tables: readonly { id: string; name: string }[];
	courseNames: readonly string[];
};
export type ReservationList = Page<ReservationListItem>;

/** `GET .../reservations/:id` */
export type ReservationDetail = {
	reservation: Reservation;
	seats: readonly SeatAssignment[];
	tables: readonly { id: string; name: string }[];
	courses: readonly CourseLine[];
	/** 顧客とつながっていて、見る権限があるときだけ */
	guest: ReservationGuest | null;
	takenByName: string | null;
	/** この詳細を読んだ時点の `change_log` の番号。これより古い変更の知らせは捨ててよい */
	seq: number;
};
export type ReservationGuest = {
	id: string;
	name: string;
	/** 乗り換えの前の来店も足した回数 */
	visitCount: number;
	noShowCount: number;
	cancelCount: number;
	lastVisitMs: number | null;
	isVip: boolean;
	isBlocked: boolean;
	tags: readonly string[];
	allergies: readonly string[];
	note: string | null;
};

/** `GET .../reservations/:id/events`。新しい順。同じ batchId は 1 回の操作で、まとめて元に戻せる */
export const reservationEventsInput = pageInput;
export type ReservationHistoryItem = LedgerEvent & {
	id: string;
	/** 共用端末からの操作なら、その端末の名前 */
	deviceName: string | null;
	/** サーバーに届いた時刻。occurredMs と離れていれば «切れている間の操作» */
	recordedMs: number;
};
export type ReservationHistory = Page<ReservationHistoryItem>;

const partyQuery = {
	partySize: queryInt(1, 1000),
	childCount: queryInt(0, 1000).optional(),
	courseId: idSchema.optional(),
	seatTypeId: idSchema.optional(),
};
const slotQuery = { date: dateSchema, ...partyQuery };
/**
 * `GET .../availability`。返事は `AvailabilityResult`（shared/domain/availability）。
 * 開いている日の空席は、画面が手元の台帳で `slotsOf` を呼ぶ。ここは台帳を持っていない日・AI・電話のため
 */
export const availabilityInput = z.object({
	...slotQuery,
	durationMinutes: queryInt(5, 1440).optional(),
	/** 日時を変える予約。自分の席を «埋まっている» と数えない */
	exceptReservationId: idSchema.optional(),
});
export type AvailabilityInput = z.output<typeof availabilityInput>;

// ==== 客向け ====

export const QUESTION_KINDS = ["text", "select", "multi_select", "yes_no"] as const;
export type GuestQuestion = {
	id: string;
	label: string;
	kind: (typeof QUESTION_KINDS)[number];
	options: readonly { value: string; label: string }[];
	isRequired: boolean;
};
export type GuestCourse = {
	id: string;
	name: string;
	description: string | null;
	priceAmount: number | null;
	priceCurrency: string;
	priceUnit: "person" | "group";
	durationMinutes: number | null;
	minParty: number;
	maxParty: number;
	imageUrls: readonly string[];
};
/** `GET /v1/restaurants/:id/booking`。予約の画面を開くのに要るもの。言語は accept-language */
export type GuestBookingPage = {
	storeId: string;
	storeName: string;
	timeZone: string;
	/** off: 受けていない / paused: 一時的に止めている（いつまでかは pausedUntilMs） */
	state: "open" | "paused" | "off";
	pausedUntilMs: number | null;
	/** request は «店の返事を待つ» 予約 */
	confirmMode: "instant" | "request";
	minParty: number;
	maxParty: number;
	/** 予約できる最初と最後の営業日 */
	firstDate: string;
	lastDate: string;
	courses: readonly GuestCourse[];
	seatTypes: readonly { id: string; name: string }[];
	questions: readonly GuestQuestion[];
	notePrompt: string | null;
	cancelPolicyText: string | null;
};

/** `GET /v1/restaurants/:id/booking/calendar`。月の暦に «空き・残りわずか・満席・休み» を出す */
export const guestCalendarInput = z
	.object({ from: dateSchema, to: dateSchema, ...partyQuery })
	.refine((input) => isWithin(input.from, input.to, 62), rangeProblem);
export type GuestCalendar = {
	days: readonly { date: string; state: "available" | "few" | "full" | "closed" | "not_open" }[];
};

/** `GET /v1/restaurants/:id/booking/slots` */
export const guestSlotsInput = z.object(slotQuery);
export type GuestSlot = {
	startMs: number;
	/** 0 時からの分。25:30 = 1530 */
	minute: number;
	endMs: number;
	isAvailable: boolean;
	isFew: boolean;
	reason: GuestReason | null;
	/** 短い滞在なら受けられる */
	shortStay: Pick<ShortStay, "durationMinutes" | "endMs"> | null;
};
export type GuestSlots = { date: string; slots: readonly GuestSlot[]; dayReason: GuestReason | null };

const answersSchema = z.record(
	idSchema,
	z.union([z.string().max(1000), z.boolean(), z.array(z.string().max(200)).max(50)]),
);
const guestCourses = fields.courses;
/** `POST /v1/restaurants/:id/booking/reservations` */
export const guestCreateInput = z
	.object({
		/** 画面が決めた予約の ID。送り直しても 1 件しかできない */
		id: idSchema,
		startMs: instantMsSchema,
		partySize: z.number().int().min(1).max(1000),
		childCount: z.number().int().min(0).max(1000).default(0),
		seatTypeId: idSchema.nullish(),
		courses: guestCourses,
		/** 短い滞在の案を客が選んだとき、その長さ */
		shortStayMinutes: z.number().int().min(5).max(1440).nullish(),
		name: textSchema(100),
		phoneE164: fields.guestPhoneE164,
		email: fields.guestEmail,
		language: textSchema(20).default("ja"),
		request: optionalTextSchema(2000),
		allergies: fields.allergies,
		occasion: optionalTextSchema(100),
		answers: answersSchema.default({}),
		/** 予約のもとになった投稿・店が作った入口の URL・満席の案内で回ってきた元の店 */
		sourceDishMediaId: idSchema.nullish(),
		entryCode: z
			.string()
			.regex(/^[a-z0-9]{4,20}$/)
			.nullish(),
		referredFromStoreId: idSchema.nullish(),
		couponId: idSchema.nullish(),
		/** 見せたキャンセルの規則の版。前払い・カードの登録がある予約では必須 */
		agreedPolicyId: idSchema.nullish(),
		marketingOptIn: z.boolean().default(false),
	})
	.refine((input) => input.childCount <= input.partySize, { message: "child_count", path: ["childCount"] })
	// 連絡が取れない予約は受けない
	.refine((input) => Boolean(input.phoneE164 || input.email), { message: "contact_required", path: ["phoneE164"] });
export type GuestCreateInput = z.input<typeof guestCreateInput>;

/** 客の画面が決済会社の部品へ渡すもの */
export type GuestPaymentStep = {
	kind: "card_guarantee" | "deposit" | "prepay";
	amountMinor: number;
	currency: string;
	clientSecret: string;
	accountId: string | null;
	/** この時刻までに済まないと、席の押さえが外れる */
	expiresMs: number;
};
export type GuestCreateResult = {
	id: string;
	code: string;
	/** hold: 支払いの手続きが残っている / requested: 店の返事待ち / confirmed: 決まった */
	status: ReservationStatus;
	/** 客が自分の予約を開くための合言葉（`/m/:token`）。作ったときの 1 回しか返さない */
	manageToken: string;
	payment: GuestPaymentStep | null;
};

/** `GET /v1/booking/:token` */
export type GuestReservation = {
	code: string;
	status: ReservationStatus;
	storeId: string;
	storeName: string;
	storePhone: string | null;
	timeZone: string;
	startMs: number;
	endMs: number;
	partySize: number;
	childCount: number;
	courses: readonly Pick<CourseLine, "courseId" | "name" | "quantity" | "unitAmount" | "currency">[];
	guestName: string | null;
	request: string | null;
	lateMinutes: number | null;
	isGuestConfirmed: boolean;
	paymentStatus: ReservationPaymentStatus;
	cancelPolicyText: string | null;
	/** この時刻を過ぎると画面からは変えられない。店へ電話してもらう */
	changeDeadlineMs: number;
	canChange: boolean;
	canCancel: boolean;
};
/** `PATCH /v1/booking/:token`。送った項目だけを変える */
export const guestChangeInput = z
	.object({
		startMs: instantMsSchema,
		partySize: z.number().int().min(1).max(1000),
		childCount: z.number().int().min(0).max(1000),
		seatTypeId: idSchema.nullable(),
		courses: z.array(guestCourses.unwrap().element).max(50),
		request: z.string().trim().max(2000).nullable(),
		allergies: fields.allergies.unwrap(),
	})
	.partial()
	.extend({ agreedPolicyId: idSchema.nullish() })
	.refine((input) => Object.keys(input).some((key) => key !== "agreedPolicyId"), "empty");
/** `GET /v1/booking/:token/cancel-preview`。押す前に «いま取り消すといくら» を見せる */
export type GuestCancelPreview = CancelPreview;
/** `POST /v1/booking/:token/cancel`。見せた額より高くなっていたら FEE_CHANGED で見せ直す */
export const guestCancelInput = z.object({
	reason: optionalTextSchema(500),
	shownFeeMinor: z.number().int().min(0),
});
/** `POST /v1/booking/:token/late` */
export const guestLateInput = z.object({ minutes: z.number().int().min(1).max(480) });

export const ANSWER_PROBLEMS = ["required", "unknown_question", "invalid"] as const;
export type AnswerProblem = { questionId: string; problem: (typeof ANSWER_PROBLEMS)[number] };
/** 店が決めた質問への答えの検査。画面と API が同じものを呼ぶ */
export function checkAnswers(
	questions: readonly GuestQuestion[],
	answers: Readonly<Record<string, unknown>>,
): AnswerProblem[] {
	const problems: AnswerProblem[] = [];
	for (const questionId of Object.keys(answers)) {
		if (!questions.some((question) => question.id === questionId)) {
			problems.push({ questionId, problem: "unknown_question" });
		}
	}
	for (const { id: questionId, kind, options, isRequired } of questions) {
		const answer = answers[questionId];
		const isEmpty =
			answer === undefined ||
			answer === null ||
			(typeof answer === "string" && answer.trim() === "") ||
			(Array.isArray(answer) && answer.length === 0);
		if (isEmpty) {
			if (isRequired) problems.push({ questionId, problem: "required" });
			continue;
		}
		const isOption = (value: unknown) => options.some((option) => option.value === value);
		const isValid = {
			text: () => typeof answer === "string",
			yes_no: () => typeof answer === "boolean",
			select: () => isOption(answer),
			multi_select: () => Array.isArray(answer) && answer.every(isOption) && new Set(answer).size === answer.length,
		}[kind]();
		if (!isValid) problems.push({ questionId, problem: "invalid" });
	}
	return problems;
}
