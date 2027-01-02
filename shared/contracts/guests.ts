/**
 * #2194 顧客の API（`/v1/business/stores/:storeId/guests`）の入出力。
 *
 * 【設計】
 * - 顧客は同じ事業者の店で共有する。ほかの店での来店は «いつ・何名» だけを見せ、メモと金額は出さない。
 * - 電話とメールは一覧にも詳細にも丸ごと入れない。`POST .../contact` で開いたときだけ返し、見た記録を残す。
 * - 見る権限の無い項目は、空の値で返して `hidden` に «何を伏せたか» を書く（空と «無い» を取り違えないように）。
 */
import { z } from "zod";
import type { GuestAutoTag } from "../domain/guest";
import type { CancelledBy, ReservationSource } from "../domain/ledger/types";
import type { ReservationStatus } from "../domain/reservationStatus";
import { dateSchema, guestEmailSchema, idSchema, optionalTextSchema, pageInput, textSchema, type Page } from "./common";

const phone = z.string().regex(/^\+[1-9]\d{6,14}$/);
const email = z.string().trim().toLowerCase().pipe(guestEmailSchema);
const words = (max: number) =>
	z
		.array(textSchema(max))
		.max(50)
		.transform((values) => [...new Set(values)]);

export const GUEST_FILTERS = [
	"allergy",
	"vip",
	"regular",
	"lapsed",
	"birthday",
	"no_show",
	"blocked",
	"duplicate",
] as const;
export type GuestFilter = (typeof GUEST_FILTERS)[number];
export const GUEST_SORTS = ["last_visit", "visits", "name", "created"] as const;
export type GuestSort = (typeof GUEST_SORTS)[number];

/** `GET .../guests`。q は名前・読み・会社・電話の下 4 桁（4 桁以上の数字なら電話として探す） */
export const guestListInput = pageInput.extend({
	q: z.string().trim().max(100).optional(),
	filter: z.enum(GUEST_FILTERS).optional(),
	tag: z.string().trim().min(1).max(50).optional(),
	sort: z.enum(GUEST_SORTS).default("last_visit"),
});
export type GuestListInput = z.output<typeof guestListInput>;

/** 伏せた項目。guest:read_contact / guest:read_sensitive / analytics:read_sales が無いとき */
export type GuestHidden = "contact" | "sensitive" | "spend";

export type GuestCard = {
	id: string;
	name: string;
	nameKana: string | null;
	company: string | null;
	/** 電話の下 4 桁。同じ名前の人を見分けるため、連絡先を見る権限が無くても出す */
	phoneLast4: string | null;
	/** 乗り換えの前の来店も足した回数 */
	visitCount: number;
	noShowCount: number;
	lastVisitMs: number | null;
	allergies: readonly string[];
	tags: readonly string[];
	autoTags: readonly GuestAutoTag[];
	isVip: boolean;
	isBlocked: boolean;
};
export type GuestList = Page<GuestCard> & {
	/** 絞り込みに合う人数。1,000 人を超えたら 1000 で止める */
	total: number;
	hidden: readonly GuestHidden[];
	/** 使っているタグ（多い順に 20 まで） */
	tags: readonly string[];
};

/**
 * `GET .../guests/lookup?phone=+81...` または `?q=やまだ`。電話を受けながら «だれか» を出し、予約の入力に写すため。
 * 同じ番号の家族や会社の人は複数返る（来店の近い順に 5 人まで）
 */
export const guestLookupInput = z
	.object({ phone: phone.optional(), email: email.optional(), q: z.string().trim().min(1).max(100).optional() })
	.refine((input) => Boolean(input.phone ?? input.email ?? input.q), { message: "phone_email_or_q" });
export type GuestLookupInput = z.output<typeof guestLookupInput>;
export type GuestMatch = GuestCard & {
	/** guest:read_contact が無ければ null */
	phoneE164: string | null;
	email: string | null;
	/** guest:read_sensitive が無ければ null */
	preferences: string | null;
	note: string | null;
};
export type GuestLookup = { items: readonly GuestMatch[] };

export type MaskedContact = { phoneLast4: string | null; emailMasked: string | null };
export type GuestDuplicate = GuestCard & { reason: "phone" | "email" | "name" };

/**
 * `GET .../guests/duplicates`。同じ人の可能性がある顧客の組。確かなものから。
 * - likely: 電話かメールが同じで、名前も同じ人とみなせる
 * - possible: 連絡先は同じだが名前が違う（家族・会社の番号のことがある）／名前だけが同じ
 */
export const guestDuplicatesInput = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) });
export type GuestDuplicateGroup = {
	reason: GuestDuplicate["reason"];
	certainty: "likely" | "possible";
	/** 来店の多い順。先頭が統合先の候補 */
	guests: readonly GuestCard[];
};
export type GuestDuplicates = { items: readonly GuestDuplicateGroup[]; total: number };

/** お客様から申し出を受けた手段 */
export const CONTACT_WAYS = ["in_store", "phone", "email", "other"] as const;
export type ContactWay = (typeof CONTACT_WAYS)[number];

/** `GET .../guests/:guestId`。統合された人の ID で呼ぶと、まとめた先の人を返す（id が変わる） */
export type GuestDetail = GuestCard & {
	/** 直すときに送り返す。ほかの人が先に直していれば断る */
	lockNo: number;
	contact: MaskedContact;
	birthday: string | null;
	preferences: string | null;
	note: string | null;
	blockedReason: string | null;
	/** お知らせを受け取る。同意と停止は `PUT .../marketing` で記録する */
	marketingOptIn: boolean;
	/** 最後に同意・停止した時刻。記録が無ければ null */
	marketingChangedMs: number | null;
	cancelCount: number;
	firstVisitMs: number | null;
	/** 前の台帳から移した回数（visitCount に含む） */
	importedVisitCount: number;
	/** 使った額。POS か手入力で会計が入った来店だけの合計。見る権限が無ければ null */
	spend: { amount: number; currency: string; visits: number } | null;
	/** いつもの席・人数・コース。来店 2 回以上から */
	usual: { tables: readonly string[]; partySize: number | null; courses: readonly string[] };
	/** まとめた人。押すと分けられる */
	merged: readonly {
		id: string;
		name: string;
		phoneLast4: string | null;
		note: string | null;
		preferences: string | null;
	}[];
	duplicates: readonly GuestDuplicate[];
	/** 本人からの削除の依頼。受け付けていなければ null */
	eraseRequest: { receivedMs: number; dueMs: number; via: ContactWay } | null;
	/** この時刻を過ぎると、保存期間の終わりで自動的に消える。期限を設けていなければ null */
	retainUntilMs: number | null;
	isAnonymized: boolean;
	createdMs: number;
	hidden: readonly GuestHidden[];
};

/** `GET .../guests/:guestId/visits`。新しい順。これからの予約も入る */
export const guestVisitsInput = pageInput;
export type GuestVisit = {
	reservationId: string;
	code: string;
	/** ほかの店の来店なら店名。この店なら null */
	storeName: string | null;
	serviceDate: string;
	startMs: number;
	partySize: number;
	status: ReservationStatus;
	source: ReservationSource;
	tables: readonly string[];
	courses: readonly string[];
	occasion: string | null;
	allergies: readonly string[];
	guestRequest: string | null;
	staffNote: string | null;
	bill: { amount: number; currency: string } | null;
	cancelledBy: CancelledBy | null;
};
export type GuestVisits = Page<GuestVisit>;

/** `POST .../guests/:guestId/contact`。見た人と時刻が操作の履歴に残る */
export type GuestContact = {
	phoneE164: string | null;
	email: string | null;
	/** まとめた人の連絡先 */
	others: readonly { name: string; phoneE164: string | null; email: string | null }[];
};

const profile = {
	name: textSchema(100),
	nameKana: optionalTextSchema(100),
	company: optionalTextSchema(100),
	phoneE164: phone.nullish().transform((value) => value ?? null),
	email: z
		.union([email, z.literal("")])
		.nullish()
		.transform((value) => value || null),
	birthday: dateSchema.nullish().transform((value) => value ?? null),
	allergies: words(50),
	preferences: optionalTextSchema(1000),
	note: optionalTextSchema(4000),
	tags: words(50),
	isVip: z.boolean(),
};
/** `POST .../guests` */
export const createGuestInput = z.object({
	...profile,
	/** 画面が決めて送る。送り直しで 2 人できない */
	id: idSchema,
	allergies: profile.allergies.default([]),
	tags: profile.tags.default([]),
	isVip: profile.isVip.default(false),
});
export type CreateGuestInput = z.output<typeof createGuestInput>;

/** `PATCH .../guests/:guestId`。送った項目だけを直す */
export const updateGuestInput = z
	.object({
		lockNo: z.number().int().min(0),
		name: profile.name.optional(),
		nameKana: z.string().trim().max(100).nullable().optional(),
		company: z.string().trim().max(100).nullable().optional(),
		phoneE164: phone.nullable().optional(),
		email: email.nullable().optional(),
		birthday: dateSchema.nullable().optional(),
		allergies: profile.allergies.optional(),
		preferences: z.string().trim().max(1000).nullable().optional(),
		note: z.string().trim().max(4000).nullable().optional(),
		tags: profile.tags.optional(),
		isVip: profile.isVip.optional(),
	})
	.strict();
export type UpdateGuestInput = z.output<typeof updateGuestInput>;

/** `PUT .../guests/:guestId/block`。停止するときは理由が要る。客には見えない */
export const blockGuestInput = z
	.object({ isBlocked: z.boolean(), reason: optionalTextSchema(500) })
	.refine((input) => !input.isBlocked || input.reason !== null, { message: "reason_required", path: ["reason"] });
export type BlockGuestInput = z.output<typeof blockGuestInput>;

/**
 * `POST .../guests/:guestId/merge`: guestId に otherGuestId をまとめる。
 * `POST .../guests/:guestId/split`: まとめた otherGuestId を元どおりに分ける。
 */
export const mergeGuestInput = z.object({ otherGuestId: idSchema });

/** `PUT .../guests/:guestId/marketing`。お知らせの同意・配信停止を、受けた手段と一緒に記録する */
export const marketingConsentInput = z.object({ isGranted: z.boolean(), via: z.enum(CONTACT_WAYS) });
export type MarketingConsentInput = z.output<typeof marketingConsentInput>;

/** `PUT .../guests/:guestId/erase-request`。本人からの削除の依頼を受け付ける。DELETE で取り下げる */
export const eraseRequestInput = z.object({ via: z.enum(CONTACT_WAYS) });
export type EraseRequestInput = z.output<typeof eraseRequestInput>;

/** `POST .../guests/:guestId/erase`。氏名・連絡先・メモを、予約・履歴・送った記録からも消す。戻せない */
export const eraseGuestInput = z.object({
	/** 誤って押さないように、画面で打ってもらった名前 */
	confirmName: textSchema(100),
});
export type EraseGuestResult = { reservations: number; messages: number };
