/**
 * #2194 客が予約する口（`/v1/restaurants/:key/booking/*` と `/v1/booking/:token/*`）の入出力。
 *
 * 【設計】
 * - 流れは «空きを見る → 仮押さえ → 連絡先を入れて確定»。押さえるのを先にするのは、入力の間に埋まると
 *   いちばん最後の画面で断ることになるため。1 画面で全部そろう入口（AI・簡単な予約）は 1 回で作る口を使う。
 * - `:key` は店舗マスターの ID・予約ページの名前（slug）・練習用の店の ID のどれでもよい。
 * - `:token` は推測できない値で、会員登録の代わり。知っている人は、その予約を見て変えられる。
 *   長い形と短い形がある（shared/domain/guestLink.ts）。
 * - 台帳の中の事情（卓・ほかの予約・断った細かい理由）は返さない。
 */
import { z } from "zod";
import type { CourseProblem, ShortStay } from "../domain/availability";
import type { CancelPreview } from "../domain/cancellationFee";
import type { CourseGroupKind } from "../domain/courseDish";
import type { CancelledBy, CourseLine, ReservationPaymentStatus } from "../domain/ledger/types";
import type { ReservationStatus } from "../domain/reservationStatus";
import { isWithin, partyQuery, rangeProblem } from "./booking";
import { dateSchema, idSchema, instantMsSchema, optionalTextSchema, queryInt, textSchema } from "./common";
import type { GuestReason } from "./errors";
import { ledgerCommandSchema } from "./ledger";

// 長さ・範囲は台帳の操作と同じ定義から取る（DB の CHECK と合わせる場所を 1 つにする）
const fields = ledgerCommandSchema.options[1].shape.changes.shape;

export const guestStoreKeySchema = z.string().regex(/^[0-9a-zA-Z][0-9a-zA-Z-]{2,49}$/);

// ==== 店が受けているか ====

export type GuestSlotTime = {
	startMs: number;
	/** その日の 0 時からの分。25:30 = 1530 */
	minute: number;
	isFew: boolean;
};
/**
 * `GET /v1/restaurants/:key/booking?partySize=2&date=2026-12-25`。店のページに «予約する» を出すかどうか。
 *
 * どの店のページからも呼ばれるので、軽く、必ず 200 で返す。受けていない店・店向けの表が無い DB は `off`。
 */
export const guestBookingInput = z.object({
	/** 付けると、空いている時刻（next）も返す */
	partySize: queryInt(1, 1000).optional(),
	/** 省くと、いちばん早く空いている日を探す */
	date: dateSchema.optional(),
});
export type GuestBookingInput = z.output<typeof guestBookingInput>;
export type GuestBookingSummary =
	| { state: "off" }
	| {
			/** paused: 一時的に止めている（pausedUntilMs まで） */
			state: "open" | "paused";
			storeId: string;
			/** 予約ページ（`/r/:key`）を開くときの鍵 */
			key: string;
			timeZone: string;
			pausedUntilMs: number | null;
			/** request は «店の返事を待つ» 予約 */
			confirmMode: "instant" | "request";
			minParty: number;
			maxParty: number;
			/** 予約できる最初と最後の営業日 */
			firstDate: string;
			lastDate: string;
			/** partySize を付けて呼んだときだけ。空きが見つからなければ slots が空 */
			next: { date: string; partySize: number; slots: readonly GuestSlotTime[] } | null;
	  };

// ==== 予約の画面 ====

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
/**
 * `GET /v1/restaurants/:key/booking/page`。予約の画面を開くのに要るもの。言語は accept-language。
 * 受けていない店でも、店があれば state = off で返る（«この店はお電話で» と出せるように）。店が無ければ 404
 */
export type GuestBookingPage = {
	storeId: string;
	key: string;
	restaurantId: string | null;
	storeName: string;
	storePhone: string | null;
	timeZone: string;
	/** 練習用の店。予約しても、本物の店には届かない */
	isPractice: boolean;
	state: "open" | "paused" | "off";
	pausedUntilMs: number | null;
	confirmMode: "instant" | "request";
	minParty: number;
	maxParty: number;
	firstDate: string;
	lastDate: string;
	/** キャンセル待ちを受けているか */
	isWaitlistOpen: boolean;
	courses: readonly GuestCourse[];
	seatTypes: readonly { id: string; name: string }[];
	questions: readonly GuestQuestion[];
	notePrompt: string | null;
	cancelPolicyText: string | null;
	/** これより前なら、客が自分で変更・取消できる（来店の何分前か） */
	changeDeadlineMinutes: number;
};

/**
 * `GET /v1/restaurants/:key/booking/courses`。コースの選択。選んだ料理の記載があるコースを先に、ほかの全件を続けて返す。
 * 「席のみ予約する」は、画面が常に先頭に置く。選べないコースも、理由を付けて返す
 */
export const guestCoursesInput = z.object({
	date: dateSchema,
	partySize: queryInt(1, 1000),
	/** 選んだ時刻（0 時からの分）。渡すと、時間帯と「来店の何分前まで」も判定する */
	minute: queryInt(0, 2160).optional(),
	seatTypeId: idSchema.optional(),
	/** お客様が選んだ料理カテゴリー */
	dishCategoryId: textSchema(100).optional(),
	/** 予約のもとになった投稿。dishCategoryId が無いときに、この投稿の料理を使う */
	sourceDishMediaId: idSchema.optional(),
	/** お客様が今、席を押さえている予約。1 日の上限に数えない */
	holdId: idSchema.optional(),
});
export type GuestCoursesInput = z.output<typeof guestCoursesInput>;
export type GuestCourseChoice = GuestCourse & {
	/** 選んだ料理が書かれている文章（例: 焼き鳥5本）。店舗が書いたまま表示する。記載が無ければ null */
	excerpt: string | null;
	/** 選べない理由。選べるときは null */
	problem: CourseProblem | null;
};
export type GuestCourseList = {
	/** 選んだ料理。分からないときは null */
	dish: { id: string; name: string } | null;
	groups: readonly {
		/** 見出しの種類。all の見出しは「コース」とし、「焼き鳥のコースはありません」とは書かない */
		kind: CourseGroupKind;
		/** kind が menu_item のときの、見出しに示す品目名 */
		itemName: string | null;
		courses: readonly GuestCourseChoice[];
	}[];
};

/** `GET /v1/restaurants/:key/booking/calendar`。月の暦に «空き・残りわずか・満席・休み» を出す */
export const guestCalendarInput = z
	.object({ from: dateSchema, to: dateSchema, ...partyQuery })
	.refine((input) => isWithin(input.from, input.to, 62), rangeProblem);
export type GuestCalendar = {
	/** not_open: まだ受付を始めていない日・もう過ぎた日 */
	days: readonly { date: string; state: "available" | "few" | "full" | "closed" | "not_open" }[];
};

/** `GET /v1/restaurants/:key/booking/slots` */
export const guestSlotsInput = z.object({
	date: dateSchema,
	...partyQuery,
	/** 希望の時刻（0 時からの分）。空いていなければ、代わりの案（alternatives）も返す */
	minute: queryInt(0, 2160).optional(),
});
export type GuestSlotsInput = z.output<typeof guestSlotsInput>;
export type GuestSlot = GuestSlotTime & {
	endMs: number;
	isAvailable: boolean;
	reason: GuestReason | null;
	/** 短い滞在なら受けられる */
	shortStay: Pick<ShortStay, "durationMinutes" | "endMs"> | null;
};
export type GuestSlots = {
	date: string;
	slots: readonly GuestSlot[];
	dayReason: GuestReason | null;
	alternatives: GuestAlternatives | null;
};
/** 希望の時刻に入らないときの案。どれも無ければ、画面は «店へ電話» を出す */
export type GuestAlternatives = {
	/** 同じ日の近い時刻 */
	times: readonly GuestSlotTime[];
	/** 近い日の、同じくらいの時刻 */
	days: readonly { date: string; startMs: number; minute: number }[];
	/** 同じ時刻に空いている、ほかの席の種類（席の種類を選んでいたときだけ） */
	seatTypes: readonly { id: string; name: string }[];
	/** 同じ事業者の別の店（店が «ほかの店も案内する» を選んでいるときだけ） */
	stores: readonly { key: string; name: string; startMs: number; minute: number }[];
	/** この日のキャンセル待ちに入れるか */
	canWait: boolean;
};

// ==== 仮押さえ → 確定 ====

const party = {
	startMs: instantMsSchema,
	partySize: z.number().int().min(1).max(1000),
	childCount: z.number().int().min(0).max(1000).default(0),
	seatTypeId: idSchema.nullish(),
	courses: fields.courses,
	/** 短い滞在の案（shortStay）を客が選んだ。長さは予約する時点でもう一度決める */
	isShortStay: z.boolean().default(false),
};
const origin = {
	/** 予約のもとになった投稿・店が作った入口の URL・満席の案内で回ってきた元の店 */
	sourceDishMediaId: idSchema.nullish(),
	entryCode: z
		.string()
		.regex(/^[a-z0-9]{4,20}$/)
		.nullish(),
	referredFromStoreId: idSchema.nullish(),
	/** 店のサイトに置いた «予約する» から来た */
	isFromStoreSite: z.boolean().default(false),
};
const answersSchema = z.record(
	idSchema,
	z.union([z.string().max(1000), z.boolean(), z.array(z.string().max(200)).max(50)]),
);
const contact = {
	name: textSchema(100),
	phoneE164: fields.guestPhoneE164,
	email: fields.guestEmail,
	language: textSchema(20).default("ja"),
	request: optionalTextSchema(2000),
	allergies: fields.allergies,
	occasion: optionalTextSchema(100),
	answers: answersSchema.default({}),
	couponId: idSchema.nullish(),
	/** 見せたキャンセルの規則の版（GuestTerms.policyId）。terms があるときは必須 */
	agreedPolicyId: idSchema.nullish(),
	marketingOptIn: z.boolean().default(false),
};
const childProblem = { message: "child_count", path: ["childCount"] };
const contactProblem = { message: "contact_required", path: ["phoneE164"] };
/** ログインしていないお客様のメールアドレスの必須は、ログインの有無が分かる API が検査する（guest-contact.ts） */
const hasContact = (input: { phoneE164?: string | null; email?: string | null }) =>
	Boolean(input.phoneE164 || input.email);

/** `POST /v1/restaurants/:key/booking/holds`。席を 10 分押さえる */
export const guestHoldInput = z
	.object({
		/** 画面が決めた予約の ID。送り直しても 1 件しかできない */
		id: idSchema,
		...party,
		...origin,
	})
	.refine((input) => input.childCount <= input.partySize, childProblem);
export type GuestHoldInput = z.input<typeof guestHoldInput>;

/** 予約に要る支払いの決まり。確定の前に見せて、同意してもらう */
export type GuestTerms = {
	policyId: string;
	kind: "none" | "card_guarantee" | "deposit" | "prepay";
	/** 予約のときに支払う額（カードの登録だけなら 0） */
	dueNowMinor: number;
	/** 取消・無断で請求しうる最大 */
	maxFeeMinor: number;
	currency: string;
	/** 客に見せる文。言語は accept-language */
	lines: readonly string[];
};
export type GuestHold = {
	id: string;
	/** この予約を開く鍵。確定・変更・取消に使う */
	token: string;
	startMs: number;
	endMs: number;
	partySize: number;
	/** この時刻を過ぎると席を手放す */
	expiresMs: number;
	confirmMode: "instant" | "request";
	terms: GuestTerms | null;
};

/** `PATCH /v1/booking/:token/hold`。日時や人数を選び直す。空の本文なら時間の延長だけ（作ってから 30 分まで） */
export const guestHoldChangeInput = z
	.object({ ...party, childCount: party.childCount.removeDefault(), isShortStay: party.isShortStay.removeDefault() })
	.partial();
/** `POST /v1/booking/:token/confirm` */
export const guestConfirmInput = z.object(contact).refine(hasContact, contactProblem);
export type GuestConfirmInput = z.input<typeof guestConfirmInput>;

/** `POST /v1/restaurants/:key/booking/reservations`。仮押さえなしで 1 回で作る */
export const guestCreateInput = z
	.object({ id: idSchema, ...party, ...origin, ...contact })
	.refine((input) => input.childCount <= input.partySize, childProblem)
	// 連絡が取れない予約は受けない
	.refine(hasContact, contactProblem);
export type GuestCreateInput = z.input<typeof guestCreateInput>;

/** 支払いの手続き。カードの画面（`/pay/:token`）を開く */
export type GuestPaymentStep = {
	kind: "card_guarantee" | "deposit" | "prepay";
	amountMinor: number;
	currency: string;
	payToken: string;
	/** 支払いの画面の URL。アプリのように、別のアドレスから開くときに使う */
	url?: string;
	/** この時刻までに済まないと、席の押さえが外れる */
	expiresMs: number;
};
export type GuestCreateResult = {
	id: string;
	/** 電話で言える短い番号 */
	code: string;
	/** hold: 支払いの手続きが残っている / requested: 店の返事待ち / confirmed: 決まった */
	status: ReservationStatus;
	/** 客が自分の予約を開く鍵（`/m/:token`）。同じ内容の送り直しでは同じ値が返る */
	token: string;
	payment: GuestPaymentStep | null;
};

// ==== 確認・変更・取消 ====

/**
 * キャンセル料と返金の結果。店の画面と同じ計算（`dueFee`）から作る。
 * - none: 請求なし（無料の期間・店の都合・免除）
 * - due: 金額は決まっているが、まだ受け取っていない
 * - paid: 受け取り済み（前払いから差し引いた場合を含む）
 */
export type GuestSettlement = {
	fee: "none" | "due" | "paid";
	feeMinor: number;
	/** 前払いから返す額。手続き中のものも含む */
	refundMinor: number;
	currency: string;
};

/** `GET /v1/booking/:token` */
export type GuestReservation = {
	id: string;
	code: string;
	status: ReservationStatus;
	storeId: string;
	/** 店の予約ページ（`/r/:key`）。もう予約できない店では null */
	storeKey: string | null;
	restaurantId: string | null;
	storeName: string;
	storePhone: string | null;
	/** 地図とカレンダーに使う。店舗マスターに無い店（練習用）は null */
	storeAddress: string | null;
	timeZone: string;
	isPractice: boolean;
	startMs: number;
	endMs: number;
	serviceDate: string;
	partySize: number;
	childCount: number;
	seatType: { id: string; name: string } | null;
	courses: readonly (Pick<CourseLine, "courseId" | "name" | "quantity" | "unitAmount" | "currency"> & {
		/** 予約した時点のコースの説明文。店舗が後で内容を変えても、変わらない */
		content: string | null;
	})[];
	guestName: string | null;
	/** メールアドレスの登録がある。無いお客様に「メールでお知らせします」と表示しない */
	hasEmail: boolean;
	request: string | null;
	allergies: readonly string[];
	occasion: string | null;
	lateMinutes: number | null;
	isGuestConfirmed: boolean;
	cancelledBy: CancelledBy | null;
	/** status = hold のとき、席を手放す時刻 */
	holdExpiresMs: number | null;
	paymentStatus: ReservationPaymentStatus;
	/** 支払いの手続きが残っているとき */
	payment: GuestPaymentStep | null;
	/** 取消・無断キャンセルのあとの金額。カードの手続きが無かった予約では null */
	settlement: GuestSettlement | null;
	cancelPolicyText: string | null;
	/** この時刻を過ぎると画面からは変えられない。店へ電話してもらう */
	changeDeadlineMs: number;
	canChange: boolean;
	canCancel: boolean;
};
/** `GET /v1/booking/mine`（ログイン中の人。匿名の利用者も含む）。これからの予約が先 */
export type GuestReservationList = {
	items: readonly (Pick<
		GuestReservation,
		| "id"
		| "code"
		| "status"
		| "storeKey"
		| "restaurantId"
		| "storeName"
		| "timeZone"
		| "startMs"
		| "endMs"
		| "partySize"
		| "isPractice"
	> & { token: string })[];
};

/** `PATCH /v1/booking/:token`。送った項目だけを変える */
export const guestChangeInput = z
	.object({
		startMs: instantMsSchema,
		partySize: z.number().int().min(1).max(1000),
		childCount: z.number().int().min(0).max(1000),
		seatTypeId: idSchema.nullable(),
		courses: z.array(fields.courses.unwrap().element).max(50),
		request: z.string().trim().max(2000).nullable(),
		allergies: fields.allergies.unwrap(),
		occasion: z.string().trim().max(100).nullable(),
	})
	.partial()
	.extend({ agreedPolicyId: idSchema.nullish() })
	.refine((input) => Object.keys(input).some((key) => key !== "agreedPolicyId"), "empty");
export type GuestChangeInput = z.output<typeof guestChangeInput>;
/** `GET /v1/booking/:token/slots`。日時の変更の候補。自分の席は «埋まっている» と数えない。返事は GuestSlots */
export const guestChangeSlotsInput = z.object({
	date: dateSchema,
	partySize: queryInt(1, 1000).optional(),
	minute: queryInt(0, 2160).optional(),
});
/** `GET /v1/booking/:token/cancel-preview`。押す前に «いま取り消すといくら» を見せる */
export type GuestCancelPreview = CancelPreview;
/** `POST /v1/booking/:token/cancel`。見せた額より高くなっていたら FEE_CHANGED で見せ直す */
export const guestCancelInput = z.object({
	reason: optionalTextSchema(500),
	shownFeeMinor: z.number().int().min(0),
});
/** `POST /v1/booking/:token/late` */
export const guestLateInput = z.object({ minutes: z.number().int().min(1).max(480) });

// ==== キャンセル待ち ====

/** `POST /v1/restaurants/:key/booking/waitlist` */
export const guestWaitInput = z
	.object({
		id: idSchema,
		date: dateSchema,
		/** 来られる時間の幅（0 時からの分） */
		fromMinute: z.number().int().min(0).max(2160),
		toMinute: z.number().int().min(0).max(2160),
		partySize: z.number().int().min(1).max(1000),
		seatTypeId: idSchema.nullish(),
		courseId: idSchema.nullish(),
		name: textSchema(100),
		phoneE164: fields.guestPhoneE164,
		email: fields.guestEmail,
		language: textSchema(20).default("ja"),
	})
	.refine((input) => input.fromMinute <= input.toMinute, { message: "minute_range", path: ["toMinute"] })
	.refine(hasContact, contactProblem);
export type GuestWaitInput = z.input<typeof guestWaitInput>;
/** `GET /v1/booking/waitlist/:token`・登録の返事 */
export type GuestWait = {
	token: string;
	/** notified: 空いたので、offer.expiresMs まで席を取り置いている */
	status: "waiting" | "notified" | "booked" | "closed";
	storeKey: string | null;
	storeName: string;
	storePhone: string | null;
	timeZone: string;
	date: string;
	fromMs: number | null;
	toMs: number | null;
	partySize: number;
	/** メールアドレスの登録がある */
	hasEmail: boolean;
	/** 取り置いている時刻。1 回押せば予約になる（`POST …/accept`） */
	offer: { startMs: number; minute: number; expiresMs: number } | null;
	/** 予約になったとき、その予約の鍵 */
	reservationToken: string | null;
};
/** `POST /v1/booking/waitlist/:token/accept`。返事は GuestCreateResult。`…/leave` は本文なし */
export const guestWaitAcceptInput = z.object({
	/** 画面が決めた予約の ID */
	id: idSchema,
	/** 見せた時刻。変わっていたら断って見せ直す */
	startMs: instantMsSchema,
});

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
