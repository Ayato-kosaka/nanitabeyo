/**
 * #2194 店の登録と設定の API（`/v1/business/stores/:storeId/...` と、運営の `/v1/admin/...`）の入出力。
 *
 * 【設計】
 * - まとめて直す画面（営業時間・受け方・卓）は、読んだときの `revision` を付けて送り返す。中身から作る版の番号なので、
 *   ほかの人が同じ所を直していれば必ず変わる。違えば `EDITED_BY_OTHERS` で断り、黙って上書きしない。
 * - 本人確認の前に入れた値は店の中の下書きで、客には 1 文字も出ない。`isPublic` がそれを表す。
 */
import { z } from "zod";
import type { HolidayRule } from "../domain/availability";
import { SERVING_SLOTS, type ServingSlot } from "../domain/menu";
import {
	BUSINESS_TYPES,
	SEAT_LIMITS,
	SETUP_STEPS,
	type PublishCheck,
	type SetupStep,
	type SetupStepState,
} from "../domain/storeSetup";
import { MAX_SLOTS_PER_DAY, type HoursSlot } from "../domain/storeHours";
import { dateSchema, idSchema, optionalTextSchema, queryInt, textSchema } from "./common";

const revision = z.string().min(1).max(100);
const minuteSchema = z.number().int().min(0).max(2160);
/** 店が打つ電話。数字だけ・ハイフン入り・全角のどれでも受け、保存は E.164 にそろえる */
const phoneSchema = z.string().trim().min(8).max(30);
const httpsUrl = z
	.string()
	.trim()
	.max(500)
	.url()
	.refine((url) => /^https?:\/\//i.test(url), "invalid_url");

// ==== 店を探す・登録する ====

/** `GET /v1/business/store-candidates`。店名か電話のどちらか */
export const storeCandidatesInput = z
	.object({ name: textSchema(100).optional(), phone: phoneSchema.optional() })
	.refine((query) => query.name || query.phone, { path: ["name"], message: "店名か電話が要ります" });
export type StoreCandidate = {
	id: string;
	name: string;
	address: string | null;
	/** 電話で確かめられるか（こちらが店の番号を持っているか） */
	hasPhone: boolean;
	/** 別の事業者が «この店の人» と確かめられている。選べるが、引き継ぎの手続きになる */
	isVerifiedByOther: boolean;
};

/** `POST .../:storeId/new-restaurant`。店舗マスターに無い店。運営が確かめて作る */
export const newRestaurantInput = z.object({
	name: textSchema(100),
	address: textSchema(300),
	phone: phoneSchema,
	latitude: z.number().min(-90).max(90).nullish(),
	longitude: z.number().min(-180).max(180).nullish(),
	website: httpsUrl.nullish(),
	note: optionalTextSchema(500),
});

// ==== はじめての設定 ====

export type SetupStatus = {
	store: {
		id: string;
		name: string;
		address: string | null;
		isDemo: boolean;
		/** 店舗マスターの店と結び付いているか。false は «新しい店» の申請中 */
		hasRestaurant: boolean;
	};
	steps: readonly { step: SetupStep; state: SetupStepState }[];
	/** 次にやる 1 つ。全部済んだら null */
	next: SetupStep | null;
	publish: {
		isPublished: boolean;
		canPublish: boolean;
		checks: readonly { check: PublishCheck; isOk: boolean }[];
	};
	/** この先 14 日で、最初に受けられる日と時刻。無ければ null */
	firstOpening: { serviceDate: string; minute: number } | null;
	contacts: readonly AlertContact[];
	trial: TrialReservation | null;
	/** 直近に選んだ業態。もう一度開いたときの初めの値 */
	businessType: (typeof BUSINESS_TYPES)[number] | null;
};
export type AlertContact = { id: string; email: string; isVerified: boolean; isMine: boolean };
export type TrialReservation = {
	id: string;
	serviceDate: string;
	startMs: number;
	partySize: number;
	tableNames: readonly string[];
};

/** `PUT .../setup/steps`。後回しにする・済んだことにする（済みは中身を見て決まるものが多い） */
export const setupStepInput = z.object({ step: z.enum(SETUP_STEPS), state: z.enum(["done", "skipped", "todo"]) });

/** `POST .../setup/agreement`。文の版は画面が見せたもの。違う版には同意できない */
export const agreementInput = z.object({
	documents: z
		.array(z.object({ kind: z.enum(["terms", "privacy", "data_processing"]), version: textSchema(30) }))
		.min(1)
		.max(3),
	signerName: textSchema(100),
	/** «この店の契約をしてよい立場です» */
	isAuthorized: z.literal(true),
});
export type AgreementDocument = {
	kind: "terms" | "privacy" | "data_processing";
	version: string;
	title: string;
	body: string;
	agreedAt: string | null;
	signerName: string | null;
};

/** `POST .../setup/seats`。席の数から卓・組・配置図を作る。もう卓があるときは断る */
export const setupSeatsInput = z
	.object({
		counterSeats: z.number().int().min(0).max(SEAT_LIMITS.counterSeats),
		tablesOfTwo: z.number().int().min(0).max(SEAT_LIMITS.tablesOfTwo),
		tablesOfFour: z.number().int().min(0).max(SEAT_LIMITS.tablesOfFour),
		privateRooms: z.number().int().min(0).max(SEAT_LIMITS.privateRooms),
		privateRoomSeats: z.number().int().min(2).max(40).default(6),
	})
	.refine((seats) => seats.counterSeats + seats.tablesOfTwo + seats.tablesOfFour + seats.privateRooms > 0, {
		path: ["counterSeats"],
		message: "席が 1 つもありません",
	});

/** `POST .../setup/reception`。業態の型を選び、よく変える 3 つだけ聞く */
export const setupReceptionInput = z.object({
	businessType: z.enum(BUSINESS_TYPES),
	webConfirmMode: z.enum(["instant", "request"]),
	webMaxParty: z.number().int().min(1).max(99),
	webLeadMinutes: z.number().int().min(0).max(20160),
});

/** `POST .../setup/contacts`。知らせの届け先を足し、確かめの番号を送る。自分のログインのメールならすぐ使える */
export const alertContactInput = z.object({ email: z.string().trim().email().max(254) });
export type AlertContactResult = {
	contact: AlertContact;
	/** つながっていない «お試し» のとき、画面に出す番号 */
	mockCode: string | null;
};
export const confirmCodeInput = z.object({
	code: z
		.string()
		.transform((value) => value.normalize("NFKC").replace(/\D/g, ""))
		.pipe(z.string().length(6)),
});

// ==== 本人確認 ====

export const VERIFICATION_METHODS = ["phone_call", "website", "document"] as const;
export type VerificationMethod = (typeof VERIFICATION_METHODS)[number];
export type VerificationRequest = {
	id: string;
	method: VerificationMethod;
	/** in_review は、番号は合ったが運営の確かめを待っているとき・書類を見ているとき */
	status: "waiting_code" | "in_review" | "approved" | "rejected" | "expired";
	createdAt: string;
	codeExpiresAt: string | null;
	attemptsLeft: number | null;
	rejectCode: string | null;
	/** 公式サイトに設置してもらう確認用コード */
	websiteMark: string | null;
	websiteUrl: string | null;
	/** つながっていない «お試し» のとき、画面に出す番号 */
	mockCode: string | null;
};
export type VerificationState = {
	status: "unverified" | "pending" | "verified" | "rejected";
	verifiedAt: string | null;
	/** 使える確かめ方。この店舗で使えないものは理由つき。送信サービスの設定が無く、動作しないものは入らない */
	methods: readonly {
		method: VerificationMethod;
		isAvailable: boolean;
		reason: "no_restaurant" | "no_phone" | "is_mobile" | "no_website" | "limit_reached" | null;
		/** かける番号の下 4 桁だけ */
		phoneTail: string | null;
		websiteUrl: string | null;
		isMock: boolean;
	}[];
	/** いま進んでいるもの */
	current: VerificationRequest | null;
	/** 今日あと何回電話を頼めるか */
	codeRequestsLeft: number;
	/** 別の事業者が先に確かめ済みで、運営が見ているとき */
	dispute: OwnershipDispute | null;
	/** «新しい店» の申請 */
	newRestaurant: { status: "pending" | "approved" | "rejected"; name: string; rejectCode: string | null } | null;
};
export type OwnershipDispute = {
	/** claimant = こちらが名乗り出た側。current = いま認められている側 */
	side: "claimant" | "current";
	status: "open" | "kept" | "moved" | "withdrawn";
	respondBy: string;
	/** この件のあとに、この店舗が最後に書類を提出した日時 */
	documentSentAt: string | null;
};
export const startVerificationInput = z.object({ method: z.enum(["phone_call", "website"]) });

// ==== 基本の情報（店ページ） ====

/** 店ページに出す支払い方法・設備。画面の文言は画面が持つ */
export const PAYMENT_METHODS = ["cash", "credit_card", "e_money", "qr_payment", "transit_card"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const AMENITIES = [
	"wifi",
	"power_outlet",
	"stroller_ok",
	"kids_chair",
	"kids_menu",
	"wheelchair_ok",
	"barrier_free_toilet",
	"diaper_table",
	"terrace",
	"tatami",
	"horigotatsu",
	"pets_ok",
	"takeout",
	"delivery",
	"english_menu",
	"projector",
	"karaoke",
	"no_dress_code",
] as const;
export type Amenity = (typeof AMENITIES)[number];
export const SMOKING_RULES = ["none", "separated", "all", "heated_only"] as const;

const flag = z.boolean().nullable();
const amount = z.number().int().min(0).max(1_000_000).nullable();
/** 文が空なら null。店ページに空の欄を出さない */
export const pageBasicInput = z
	.object({
		lockNo: z.number().int().min(0),
		displayName: optionalTextSchema(100),
		nameKana: optionalTextSchema(100),
		shortName: optionalTextSchema(20),
		nameEn: optionalTextSchema(100),
		headline: optionalTextSchema(60),
		description: optionalTextSchema(2000),
		accessNote: optionalTextSchema(500),
		phone: phoneSchema.nullable(),
		website: httpsUrl.nullable(),
		paymentMethods: z.array(z.enum(PAYMENT_METHODS)).max(PAYMENT_METHODS.length),
		amenities: z.array(z.enum(AMENITIES)).max(AMENITIES.length),
		hasPrivateRoom: flag,
		canPrivateHire: flag,
		hasParking: flag,
		welcomesChildren: flag,
		smoking: z.enum(SMOKING_RULES).nullable(),
		budgetLunchAmount: amount,
		budgetDinnerAmount: amount,
	})
	.partial({ nameEn: true });
export type PageBasicInput = z.input<typeof pageBasicInput>;
export type PageBasic = Omit<z.output<typeof pageBasicInput>, "nameEn"> & { nameEn: string | null };

export type ValueSource = "owner" | "official_site" | "user" | "import" | "none";
export type SourcedLink = {
	kind: "phone" | "website";
	value: string;
	source: ValueSource;
	/** 取った日 */
	fetchedAt: string;
	isHidden: boolean;
};
export type ChangeRequestKind = "name" | "location" | "closure" | "reopening" | "new_restaurant";
export type ChangeRequest = {
	id: string;
	kind: ChangeRequestKind;
	status: "pending" | "approved" | "rejected" | "withdrawn";
	before: Readonly<Record<string, unknown>>;
	after: Readonly<Record<string, unknown>>;
	reason: string | null;
	rejectCode: string | null;
	createdAt: string;
};
/** 完成度の 10 項目。店ページで足りない所へ飛ぶ */
export const PAGE_ITEMS = [
	"hours",
	"phone",
	"headline",
	"description",
	"access",
	"payment",
	"budget",
	"photos",
	"menus",
	"reception",
] as const;
export type PageItem = (typeof PAGE_ITEMS)[number];
export type StorePage = {
	basic: PageBasic;
	/** 店が直接は直せない項目。変えるときは申請する */
	master: {
		name: string;
		address: string | null;
		latitude: number | null;
		longitude: number | null;
		/** 店が確かめて鍵を掛けた列（取り込みで変わらない） */
		lockedFields: readonly ("name" | "address" | "location")[];
	};
	links: readonly SourcedLink[];
	/** 客に見えているか。false は本人確認の前（下書き）・隠しているとき */
	isPublic: boolean;
	isPublished: boolean;
	/** 昼・夜のメニュー全体を停止している時間帯。お客様に表示しない */
	pausedSlots: readonly ServingSlot[];
	isVerified: boolean;
	/** 練習用の店舗。本人確認も公開も無いので、画面で案内しない */
	isDemo: boolean;
	/** 別の会社が同じ店舗の登録を申請しているとき、書類を提出する期限。提出済みなら null */
	disputeRespondBy: string | null;
	/** なに食べよの店ページ。店舗マスターに無い店は null */
	publicPath: string | null;
	items: readonly { item: PageItem; isDone: boolean }[];
	updatedAt: string | null;
	infoConfirmedAt: string | null;
	requests: readonly ChangeRequest[];
};
export const pageVisibilityInput = z.object({ isPublished: z.boolean() });
/** `PUT .../page/slots/visibility`。昼または夜のメニュー全体を停止・再開する */
export const slotVisibilityInput = z.object({ slot: z.enum(SERVING_SLOTS), isPaused: z.boolean() });
/** `PUT .../page/links/visibility`。取り込んだ値を «うちの店では違う» で隠す・戻す */
export const linkVisibilityInput = z.object({
	kind: z.enum(["phone", "website"]),
	value: textSchema(500),
	isHidden: z.boolean(),
});

/** `POST .../change-requests`。運営が確かめてから変わる */
export const changeRequestInput = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("name"), name: textSchema(100), reason: optionalTextSchema(500) }),
	z.object({
		kind: z.literal("location"),
		address: textSchema(300),
		latitude: z.number().min(-90).max(90).nullish(),
		longitude: z.number().min(-180).max(180).nullish(),
		reason: optionalTextSchema(500),
	}),
	z.object({ kind: z.literal("closure"), closedOn: dateSchema, reason: optionalTextSchema(500) }),
	z.object({ kind: z.literal("reopening"), reason: optionalTextSchema(500) }),
]);
export type ChangeRequestInput = z.input<typeof changeRequestInput>;

// ==== 営業時間 ====

const slotSchema = z.object({
	openMinute: z.number().int().min(0).max(1439),
	closeMinute: z.number().int().min(1).max(1740),
});
const holidayRule = z.enum(["as_weekday", "as_sunday", "closed"]);
const periodInput = z
	.object({
		/** 省くと新しく作る。いまの時間帯の ID を付けると、コースなどの結び付きが残る */
		id: idSchema.nullish(),
		name: textSchema(50),
		daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1).max(7),
		startMinute: minuteSchema,
		endMinute: minuteSchema,
		lastEntryMinute: minuteSchema,
		isWebOpen: z.boolean().default(true),
		/** 一斉スタート。空なら刻みごと */
		startMinutes: z.array(minuteSchema).max(20).default([]),
	})
	.refine((period) => period.startMinute <= period.lastEntryMinute && period.lastEntryMinute <= period.endMinute, {
		path: ["lastEntryMinute"],
		message: "最後の入店は、始まりと終わりの間にしてください",
	});
export type ReceptionPeriodRow = {
	id: string;
	name: string;
	daysOfWeek: number[];
	startMinute: number;
	endMinute: number;
	lastEntryMinute: number;
	isWebOpen: boolean;
	startMinutes: readonly number[];
};
export const storeHoursInput = z.object({
	revision,
	/** 添字は曜日（0 = 日曜） */
	week: z.array(z.array(slotSchema).max(MAX_SLOTS_PER_DAY)).length(7),
	lastOrderFoodMinutes: z.number().int().min(0).max(360).nullable(),
	lastOrderDrinkMinutes: z.number().int().min(0).max(360).nullable(),
	holidayRule,
	/** true なら、ネット受付の時間帯を営業時間から作る */
	isReceptionSame: z.boolean(),
	lastEntryMinutesBefore: z.number().int().min(0).max(600),
	/** isReceptionSame が false のときだけ使う */
	periods: z.array(periodInput).max(20).optional(),
});
export type StoreHoursInput = z.input<typeof storeHoursInput>;
export type StoreHours = {
	revision: string;
	week: readonly (readonly HoursSlot[])[];
	lastOrderFoodMinutes: number | null;
	lastOrderDrinkMinutes: number | null;
	holidayRule: HolidayRule;
	isReceptionSame: boolean;
	lastEntryMinutesBefore: number;
	periods: readonly ReceptionPeriodRow[];
	/** いまの値の出どころ。none は «まだ入っていない» */
	source: ValueSource;
	fetchedAt: string | null;
	isPublic: boolean;
	timeZone: string;
};

/** `POST .../hours/impact`。保存する前に、変更によって営業時間外になる予約を確認する。何も書かない */
export const hoursImpactInput = storeHoursInput.pick({ week: true, holidayRule: true });
export type HoursImpactInput = z.input<typeof hoursImpactInput>;

// ==== 休みと特別な日 ====

export type CalendarEntry = {
	/** まとめて入れた分は 1 つの ID で消せる */
	id: string;
	seriesId: string | null;
	serviceDate: string;
	kind: "closed" | "web_stop" | "special_hours";
	startMinute: number | null;
	endMinute: number | null;
	seatTypeId: string | null;
	note: string | null;
	publicNote: string | null;
};
export type CalendarDay = {
	date: string;
	holidayName: string | null;
	/** その日に実際に開いている時間。空なら休み */
	hours: readonly HoursSlot[];
	/** ふだんの曜日と違うか */
	isChanged: boolean;
	reservations: { count: number; covers: number };
};
export type StoreCalendar = {
	today: string;
	holidayRule: HolidayRule;
	entries: readonly CalendarEntry[];
	days: readonly CalendarDay[];
};
export const calendarRangeInput = z
	.object({ from: dateSchema, to: dateSchema })
	.refine((range) => range.from <= range.to, { path: ["to"], message: "終わりの日が先です" })
	.refine((range) => Date.parse(range.to) - Date.parse(range.from) <= 186 * 86_400_000, {
		path: ["to"],
		message: "6 か月までです",
	});

const calendarChange = z.object({
	dates: z.array(dateSchema).min(1).max(186),
	kind: z.enum(["closed", "web_stop", "special_hours"]),
	/** closed・web_stop で空なら 1 日じゅう。special_hours は 1〜3 コマ */
	slots: z
		.array(z.object({ startMinute: minuteSchema, endMinute: minuteSchema }))
		.max(MAX_SLOTS_PER_DAY)
		.default([]),
	seatTypeId: idSchema.nullish(),
	/** 店の中だけの理由 */
	note: optionalTextSchema(200),
	/** 客に見せる理由 */
	publicNote: optionalTextSchema(200),
});
type CalendarChange = z.output<typeof calendarChange>;
const checkCalendarChange = (change: CalendarChange, ctx: z.RefinementCtx) => {
	if (change.kind === "special_hours" && change.slots.length === 0) {
		ctx.addIssue({ code: "custom", path: ["slots"], message: "時間が要ります" });
	}
	if (change.seatTypeId && change.kind !== "web_stop") {
		ctx.addIssue({ code: "custom", path: ["seatTypeId"], message: "席の種類は、ネット予約の受付の停止だけで選べます" });
	}
	const sorted = [...change.slots].sort((a, b) => a.startMinute - b.startMinute);
	sorted.forEach((slot, index) => {
		if (slot.startMinute >= slot.endMinute || (index > 0 && slot.startMinute < sorted[index - 1]!.endMinute)) {
			ctx.addIssue({ code: "custom", path: ["slots"], message: "時間が重なっているか、終わりが先です" });
		}
	});
};
/** `POST .../special-days/impact`。保存する前に、その日にもう受けている予約を見る。何も書かない */
export const calendarImpactInput = calendarChange.superRefine(checkCalendarChange);
/** 設定の変更によって、店舗からの連絡が必要になる予約 */
export type ReservationImpact = {
	count: number;
	covers: number;
	/** 早い順に 200 件まで */
	reservations: readonly {
		id: string;
		serviceDate: string;
		startMs: number;
		partySize: number;
		guestName: string | null;
		phoneTail: string | null;
		status: string;
	}[];
};
/** `POST .../special-days`。予約がある日を閉じるときは、見せた件数を付ける。増えていたら断る */
export const calendarSaveInput = calendarChange
	.extend({ acknowledgedReservations: z.number().int().min(0).default(0) })
	.superRefine(checkCalendarChange);
export type CalendarSaveInput = z.input<typeof calendarSaveInput>;
/** `POST .../special-days/remove`。日付ごとにふだんどおりへ戻す */
export const calendarRemoveInput = z.object({ ids: z.array(idSchema).min(1).max(600) });
export const holidayRuleInput = z.object({ holidayRule });

// ==== ネット受付の規則 ====

const limit = (max: number) => z.number().int().min(1).max(max).nullable();
export const receptionInput = z
	.object({
		revision,
		webEnabled: z.boolean(),
		webConfirmMode: z.enum(["instant", "request"]),
		requestExpireHours: z.number().int().min(1).max(168),
		webMinParty: z.number().int().min(1).max(99),
		webMaxParty: z.number().int().min(1).max(99),
		webLeadMinutes: z.number().int().min(0).max(20160),
		webMaxDaysAhead: z.number().int().min(1).max(365),
		webChangeDeadlineMinutes: z.number().int().min(0).max(20160),
		slotMinutes: z.union([z.literal(15), z.literal(30), z.literal(60)]),
		defaultDurationMinutes: z.number().int().min(15).max(720),
		turnoverMinutes: z.number().int().min(0).max(120),
		durations: z
			.array(
				z.object({
					minParty: z.number().int().min(1).max(99),
					maxParty: z.number().int().min(1).max(99),
					durationMinutes: z.number().int().min(15).max(720),
					/** 満席の場合に案内する短い滞在時間（#2298）。null は案内しない */
					shortMinutes: z.number().int().min(15).max(720).nullable().default(null),
				}),
			)
			.max(10),
		/** 同じ時刻に来る組数・人数、同時に店内にいる人数の上限。null は上限なし */
		arrivalMaxGroups: limit(500),
		arrivalMaxCovers: limit(5000),
		concurrentMaxCovers: limit(5000),
		waitlistEnabled: z.boolean(),
		/**
		 * 配席を確定する時刻。その日の最初の入店時刻の何分前か（#2298）。
		 * 【互換性】この項目を持たない版の画面からの保存では、いまの値を変えない
		 */
		freezeMinutesBeforeOpen: z.number().int().min(0).max(2880).optional(),
		cancelPolicyText: optionalTextSchema(1000),
		guestNotePrompt: optionalTextSchema(200),
	})
	.refine((rules) => rules.webMinParty <= rules.webMaxParty, {
		path: ["webMaxParty"],
		message: "最大の人数を、最小より大きくしてください",
	})
	.superRefine((rules, ctx) => {
		const sorted = rules.durations.map((row, index) => ({ ...row, index })).sort((a, b) => a.minParty - b.minParty);
		sorted.forEach((row, at) => {
			if (row.minParty > row.maxParty || (at > 0 && row.minParty <= sorted[at - 1]!.maxParty)) {
				ctx.addIssue({ code: "custom", path: ["durations", row.index], message: "人数の幅が重なっています" });
			}
			// 同じ長さ以上では «短い滞在» にならず、案内が一度も出ないまま設定だけが残る
			if (row.shortMinutes !== null && row.shortMinutes >= row.durationMinutes) {
				ctx.addIssue({
					code: "custom",
					path: ["durations", row.index, "shortMinutes"],
					message: "短い滞在時間は、滞在時間より短くしてください",
				});
			}
		});
	});
export type ReceptionInput = z.input<typeof receptionInput>;
export type StoreReception = z.output<typeof receptionInput> & {
	freezeMinutesBeforeOpen: number;
	/** «いまだけ止めている» とき、いつまでか */
	webPausedUntilMs: number | null;
	isVerified: boolean;
};
/** `POST .../reception/preview`。この設定だと、明日と次の土曜に客から何が見えるか */
export type ReceptionPreview = {
	days: readonly {
		serviceDate: string;
		partySize: number;
		/** いまの設定と、直した後の設定で、客が選べる時刻 */
		before: readonly number[];
		after: readonly number[];
	}[];
};

// ==== 卓とフロア ====

export const SEAT_KINDS = [
	"table",
	"counter",
	"private_room",
	"semi_private",
	"terrace",
	"tatami",
	"sofa",
	"standing",
	"other",
] as const;
export type SeatKind = (typeof SEAT_KINDS)[number];
const position = z.number().finite().min(0).max(10_000);
const size = z.number().finite().min(20).max(2_000);
const areaInput = z.object({
	id: idSchema,
	name: textSchema(50),
	width: z.number().int().min(200).max(10_000),
	height: z.number().int().min(200).max(10_000),
	/** 壁・入口・柱などの飾り */
	decorations: z
		.array(
			z.object({
				kind: z.enum(["wall", "entrance", "kitchen", "toilet", "register", "plant"]),
				x: position,
				y: position,
				width: size,
				height: z.number().finite().min(4).max(2_000),
				label: optionalTextSchema(20),
			}),
		)
		.max(60)
		.default([]),
});
const seatTypeInput = z.object({
	id: idSchema,
	name: textSchema(50),
	kind: z.enum(SEAT_KINDS),
	isWebVisible: z.boolean(),
	isSmoking: z.boolean(),
});
const tableInput = z
	.object({
		id: idSchema,
		areaId: idSchema.nullable(),
		seatTypeId: idSchema,
		name: textSchema(20),
		minParty: z.number().int().min(1).max(500),
		maxParty: z.number().int().min(1).max(500),
		earlyMinParty: z.number().int().min(1).max(500).nullable().default(null),
		priority: z.number().int().min(1).max(1000),
		isShared: z.boolean(),
		isWebSellable: z.boolean(),
		isActive: z.boolean(),
		posX: position,
		posY: position,
		width: size,
		height: size,
		rotation: z.number().finite().min(0).max(359),
		shape: z.enum(["rect", "round", "counter"]),
	})
	.refine((table) => table.minParty <= table.maxParty, { path: ["maxParty"], message: "人数の幅が逆です" });
const groupInput = z
	.object({
		id: idSchema,
		name: optionalTextSchema(50),
		tableIds: z.array(idSchema).min(2).max(10),
		minParty: z.number().int().min(1).max(500),
		maxParty: z.number().int().min(1).max(500),
	})
	.refine((group) => group.minParty <= group.maxParty, { path: ["maxParty"], message: "人数の幅が逆です" });
/**
 * `PUT .../floor`。画面にある全部を送る。消した卓は、予約で使ったことがあれば «使わない» になる。
 * 並び順は配列の順。
 */
export const floorInput = z
	.object({
		revision,
		areas: z.array(areaInput).max(30),
		seatTypes: z.array(seatTypeInput).max(30),
		tables: z.array(tableInput).max(300),
		groups: z.array(groupInput).max(500),
	})
	.superRefine((floor, ctx) => {
		const areaIds = new Set(floor.areas.map((area) => area.id));
		const seatTypeIds = new Set(floor.seatTypes.map((type) => type.id));
		const tableIds = new Set(floor.tables.map((table) => table.id));
		const names = new Set<string>();
		const fail = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
		floor.tables.forEach((table, index) => {
			if (table.areaId && !areaIds.has(table.areaId)) fail(["tables", index, "areaId"], "エリアがありません");
			if (!seatTypeIds.has(table.seatTypeId)) fail(["tables", index, "seatTypeId"], "席の種類がありません");
			if (table.isActive && names.has(table.name)) fail(["tables", index, "name"], "同じ名前の卓があります");
			if (table.isActive) names.add(table.name);
		});
		floor.groups.forEach((group, index) => {
			const isKnown = group.tableIds.every((id) => tableIds.has(id));
			if (!isKnown || new Set(group.tableIds).size !== group.tableIds.length) {
				fail(["groups", index, "tableIds"], "組の卓がありません");
			}
		});
	});
export type FloorInput = z.input<typeof floorInput>;
type FloorRows = z.output<typeof floorInput>;
export type FloorArea = FloorRows["areas"][number];
export type FloorSeatType = FloorRows["seatTypes"][number];
export type FloorTable = FloorRows["tables"][number];
export type FloorGroup = FloorRows["groups"][number];
export type StoreFloor = FloorRows & {
	/** これから使う予約がある卓。外す前に «◯件の予約があります» と言う */
	upcoming: Readonly<Record<string, number>>;
};

// ==== リンクと QR ====

export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{2,49}$/;
/** 予約ページの道と、当社の名前に見えるものは取れない */
const RESERVED_SLUGS = new Set([
	...["admin", "api", "app", "assets", "auth", "book", "booking", "business", "dev", "embed", "help", "login"],
	...["manage", "nanitabeyo", "new", "official", "ops", "pay", "privacy", "r", "reserve", "support", "terms", "www"],
]);
export const slugInput = z.object({
	slug: z
		.string()
		.trim()
		.toLowerCase()
		.regex(SLUG_PATTERN)
		.refine((slug) => !RESERVED_SLUGS.has(slug), "reserved"),
});
export type EntryLink = { id: string; code: string; name: string; isActive: boolean; reservationCount: number };
export type StoreLinks = {
	slug: string | null;
	/** 店名などから作った候補 */
	suggestedSlug: string;
	/** 開くと «準備中» と出る */
	isPublished: boolean;
	restaurantId: string | null;
	links: readonly EntryLink[];
};
export const entryLinkInput = z.object({ id: idSchema.optional(), name: textSchema(60) });
export const entryLinkUpdateInput = z.object({ name: textSchema(60).optional(), isActive: z.boolean().optional() });

// ==== 運営（/v1/admin） ====

export const reviewListInput = z.object({
	status: z.enum(["pending", "done"]).default("pending"),
	limit: queryInt(1, 100).default(50),
});
export type ReviewStore = {
	id: string;
	name: string;
	organizationName: string;
	restaurantId: string | null;
	restaurantName: string | null;
	restaurantAddress: string | null;
	restaurantPhones: readonly { value: string; source: string }[];
	verificationStatus: string;
};
export type VerificationReview = {
	id: string;
	method: string;
	status: "pending" | "approved" | "rejected" | "expired";
	createdAt: string;
	reviewedAt: string | null;
	/** 対応した運営の担当者 */
	reviewedByName: string | null;
	rejectCode: string | null;
	store: ReviewStore;
	hasDocument: boolean;
	/** お試しの電話で番号が合ったもの。本当の店の人かは、ここで確かめる */
	isCodePassed: boolean;
	websiteUrl: string | null;
	/** この店の前の申請の数 */
	previousCount: number;
	/** 同じ店をもう認めている事業者がいる */
	isTakenByOther: boolean;
};
export type ChangeRequestReview = ChangeRequest & {
	store: ReviewStore;
	reviewedAt: string | null;
	reviewedByName: string | null;
	/**
	 * 取り下げ。運営の処理ではないため、reviewedAt は null になる。
	 * by_store: 店舗が取り消した / operator_changed: 店舗の運営者が替わった。記録から判断できない場合は null
	 */
	withdrawn: { at: string; reason: WithdrawReason | null } | null;
	/** 近くにある似た名前の店。«新しい店» が二重に登録されるのを防ぐ */
	similar: readonly { id: string; name: string; address: string | null }[];
};
export type WithdrawReason = "by_store" | "operator_changed";
export type DisputeReview = {
	id: string;
	status: "open" | "kept" | "moved" | "withdrawn";
	reviewedAt: string | null;
	reviewedByName: string | null;
	restaurantName: string;
	current: ReviewStore;
	claimant: ReviewStore;
	/** それぞれの会社が最後に提出した書類（GET /v1/admin/verifications/:id/document で開く） */
	currentDocumentId: string | null;
	claimantDocumentId: string | null;
	respondBy: string;
	createdAt: string;
};
export const REJECT_CODES = [
	"unreadable",
	"name_mismatch",
	"address_mismatch",
	"expired_document",
	"not_a_restaurant",
	"duplicate",
	"insufficient_evidence",
	"other",
] as const;
export type RejectCode = (typeof REJECT_CODES)[number];
export const reviewDecisionInput = z.discriminatedUnion("decision", [
	z.object({
		decision: z.literal("approve"),
		note: optionalTextSchema(500),
		/** «新しい店» を、もうある店と結び付けるとき */
		restaurantId: idSchema.nullish(),
		latitude: z.number().min(-90).max(90).nullish(),
		longitude: z.number().min(-180).max(180).nullish(),
	}),
	z.object({ decision: z.literal("reject"), rejectCode: z.enum(REJECT_CODES), note: optionalTextSchema(500) }),
]);
export const disputeDecisionInput = z.object({ decision: z.enum(["keep", "move"]), note: optionalTextSchema(500) });
