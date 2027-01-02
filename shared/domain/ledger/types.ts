/**
 * #2194 予約台帳の «1 日ぶんの状態» と «変更» の型。
 *
 * 【設計】
 * - サーバー（DB の行）と画面（端末の中の写し）が同じ形を持つ。項目の名前は DB の列と 1 対 1 で、
 *   対応は columns.ts が持つ（`startMs` ↔ `start_at`）。時刻はすべてエポックミリ秒の数値。
 * - 変更（PatchOp）は «どの表のどの行をどう変えるか»。サーバーは SQL に、画面は state に、
 *   同じ順で当てる。だから decide の答えを 2 回書かない。
 * - 卓割りと注文するコースは «その予約のぶんを丸ごと差し替える»。行ごとの差分にすると、
 *   端末とサーバーで行の ID がずれる。
 */
import type { CalendarOverride, DurationRule, HolidayRule, ServicePeriod } from "../availability";
import type { ReservationStatus } from "../reservationStatus";
import type { SeatingMove } from "../seating";

export const RESERVATION_SOURCES = [
	"phone",
	"walk_in",
	"store_page",
	"store_site",
	"ai_chat",
	"ai_voice",
	"site_controller",
	"pos",
	"staff",
	"import",
] as const;
export type ReservationSource = (typeof RESERVATION_SOURCES)[number];

export const ACTOR_KINDS = [
	"guest",
	"member",
	"staff",
	"store_ai",
	"guest_ai",
	"voice_ai",
	"media",
	"pos",
	"auto_assign",
	"operator",
	"system",
] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];
export type LedgerActor = { kind: ActorKind; id: string | null; name: string | null };
/** 予約と顧客を自動で結び付ける処理。履歴では kind が system、name がこの値になる */
export const GUEST_LINK_JOB = "guest_link";

export const PAYMENT_STATUSES = [
	"none",
	"pending",
	"card_saved",
	"authorized",
	"captured",
	"partially_refunded",
	"refunded",
	"fee_pending",
	"fee_paid",
	"fee_failed",
	"waived",
	"released",
	"failed",
] as const;
export type ReservationPaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const CANCELLED_BY = ["guest", "store", "media", "system"] as const;
export type CancelledBy = (typeof CANCELLED_BY)[number];

export const LOCK_KINDS = ["none", "seat_type", "table"] as const;
export type LockKind = (typeof LOCK_KINDS)[number];
export const LOCK_REASONS = ["requested", "moved_by_staff", "near_start", "frozen", "seated"] as const;
export type LockReason = (typeof LOCK_REASONS)[number];

/** `booking.reservations`。客のリンクの合言葉と冪等の鍵は、端末へ渡さないので持たない */
export type Reservation = {
	id: string;
	/** 電話で言える短い番号 */
	code: string;
	status: ReservationStatus;
	partySize: number;
	childCount: number;
	startMs: number;
	/** 予定の終わり。早く帰っても書き換えない（卓を空けるのは卓割りの行のほう） */
	endMs: number;
	serviceDate: string;
	servicePeriodId: string | null;
	source: ReservationSource;
	sourceMedia: string | null;
	sourceDishMediaId: string | null;
	externalId: string | null;
	entryLinkId: string | null;
	referredFromStoreId: string | null;
	guestId: string | null;
	guestName: string | null;
	guestPhoneE164: string | null;
	guestEmail: string | null;
	guestLanguage: string;
	guestRequest: string | null;
	allergies: readonly string[];
	occasion: string | null;
	staffNote: string | null;
	tags: readonly string[];
	answers: Readonly<Record<string, unknown>>;
	riskFlags: readonly string[];
	isPrivateHire: boolean;
	/** 席の種類の希望。自動配席はこの種類の卓にだけ置く */
	seatTypeId: string | null;
	lockKind: LockKind;
	lockReason: LockReason | null;
	isUnassigned: boolean;
	holdExpiresMs: number | null;
	requestExpiresMs: number | null;
	overrideReason: string | null;
	lateMinutes: number | null;
	guestConfirmedMs: number | null;
	arrivedMs: number | null;
	seatedMs: number | null;
	paidMs: number | null;
	leftMs: number | null;
	/** 店が受けた最初の時刻。取り消しても残る。cancelled で null なら «お断り・確定の前の取りやめ» */
	confirmedMs: number | null;
	cancelledMs: number | null;
	cancelledBy: CancelledBy | null;
	cancelReason: string | null;
	billAmount: number | null;
	billCurrency: string;
	paymentStatus: ReservationPaymentStatus;
	isDisputed: boolean;
	takenByStaffId: string | null;
	createdByKind: ActorKind;
	createdById: string | null;
	createdMs: number;
	updatedMs: number;
	/** 変えるたびに 1 増える。端末は «何を見て押したか» としてこれを送る */
	lockNo: number;
};

/** `booking.reservation_tables` */
export type SeatAssignment = {
	tableId: string;
	startMs: number;
	endMs: number;
	/** DB の重なりの検査に掛ける行か。相席の卓・取消・退店のあとは外す */
	isBlocking: boolean;
	/** 店が分かって重ねた */
	allowOverlap: boolean;
};

/** `booking.reservation_courses` */
export type CourseLine = {
	courseId: string | null;
	name: string;
	quantity: number;
	unitAmount: number | null;
	currency: string;
	note: string | null;
};

export type LedgerTable = {
	id: string;
	areaId: string | null;
	seatTypeId: string;
	name: string;
	minParty: number;
	maxParty: number;
	earlyMinParty: number | null;
	priority: number;
	isShared: boolean;
	isWebSellable: boolean;
	isActive: boolean;
	posX: number;
	posY: number;
	width: number;
	height: number;
	rotation: number;
	shape: "rect" | "round" | "counter";
	sortOrder: number;
};
export type LedgerTableGroup = {
	id: string;
	name: string | null;
	tableIds: readonly string[];
	minParty: number;
	maxParty: number;
	priority: number;
};
export type LedgerArea = { id: string; name: string; width: number; height: number; sortOrder: number };
export type LedgerSeatType = {
	id: string;
	name: string;
	kind: "table" | "counter" | "private_room" | "semi_private" | "terrace" | "tatami" | "sofa" | "standing" | "other";
	isWebVisible: boolean;
	isSmoking: boolean;
	sortOrder: number;
};

export type LedgerCourse = {
	id: string;
	name: string;
	priceAmount: number | null;
	priceCurrency: string;
	priceUnit: "person" | "group";
	durationMinutes: number | null;
	minParty: number;
	maxParty: number;
	leadMinutes: number;
	cutoffDays: number | null;
	cutoffMinute: number | null;
	dailyLimit: number | null;
	daysOfWeek: readonly number[];
	availableFrom: string | null;
	availableUntil: string | null;
	servicePeriodIds: readonly string[];
	seatTypeIds: readonly string[];
	isWebVisible: boolean;
	isActive: boolean;
	sortOrder: number;
};

/** `booking.table_blocks`。tableId が null なら店全体 */
export type TableBlock = {
	id: string;
	tableId: string | null;
	startMs: number;
	endMs: number;
	seriesId: string | null;
	reason: string | null;
};

export const WAITLIST_STATUSES = ["waiting", "notified", "seated", "booked", "left", "expired"] as const;
export type WaitlistStatus = (typeof WAITLIST_STATUSES)[number];
/** `booking.waitlist` */
export type WaitlistEntry = {
	id: string;
	kind: "cancellation" | "walk_in";
	serviceDate: string;
	partySize: number;
	desiredFromMs: number | null;
	desiredToMs: number | null;
	guestId: string | null;
	guestName: string;
	guestPhoneE164: string | null;
	guestEmail: string | null;
	/** 連絡先を閲覧する権限が無い人へ返すときだけ付く。guestEmail は空にしてあるため、登録の有無をここで示す */
	hasEmail?: boolean;
	guestLanguage: string;
	seatTypeId: string | null;
	courseId: string | null;
	ticketNo: number | null;
	status: WaitlistStatus;
	notifiedMs: number | null;
	offerExpiresMs: number | null;
	reservationId: string | null;
	createdMs: number;
};

export const DAY_STATES = ["open", "awaiting_confirm", "frozen", "closed"] as const;
export type DayState = (typeof DAY_STATES)[number];
/** 前回確かめたときの卓割り。予約の ID → 卓の ID と時刻 */
export type ReviewedSnapshot = Readonly<
	Record<string, { tableIds: readonly string[]; startMs: number; partySize: number }>
>;
/** `booking.service_days` */
export type ServiceDay = {
	id: string;
	serviceDate: string;
	state: DayState;
	frozenMs: number | null;
	frozenBy: string | null;
	reviewedSnapshot: ReviewedSnapshot | null;
	reviewedMs: number | null;
	reviewedBy: string | null;
	closedMs: number | null;
	report: DayReport | null;
};
export type DayReport = {
	groups: number;
	covers: number;
	walkIns: number;
	noShows: number;
	cancelled: number;
	bySource: Readonly<Partial<Record<ReservationSource, { groups: number; covers: number }>>>;
	/** 会計額の合計。POS がつながっていない店は 0 */
	salesAmount: number;
	billedGroups: number;
};

/** `booking.staff_sections`。担当の卓 */
export type StaffSection = {
	id: string;
	serviceDate: string;
	servicePeriodId: string | null;
	staffId: string;
	tableIds: readonly string[];
};

export const INBOX_KINDS = [
	"new",
	"changed",
	"cancelled",
	"request",
	"duplicate",
	"pos_match",
	"delivery_failed",
	"overlap",
	"voice",
	"freeze_confirm",
	"payment",
	"offline_conflict",
	"risk",
	"waitlist",
	"unattended",
	"web_guard",
	"correction",
	"ai_proposal",
] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];
/** 受信の通知。対応を求めないので、件数（受付管理・要対応）には含めない */
export const INBOX_NOTICE_KINDS = ["new", "changed", "cancelled", "waitlist"] as const satisfies readonly InboxKind[];
/** `booking.inbox_items`。payload の形は kind と payload.code で決まる */
export type InboxItem = {
	id: string;
	kind: InboxKind;
	reservationId: string | null;
	payload: Readonly<Record<string, unknown>>;
	status: "open" | "done";
	handledBy: string | null;
	handledName: string | null;
	handledMs: number | null;
	createdMs: number;
};

/** `booking.store_settings` のうち、台帳の判定に効くもの */
export type LedgerSettings = {
	slotMinutes: number;
	turnoverMinutes: number;
	dayEndHour: number;
	/** 人数の規則に当てはまらないときの滞在 */
	defaultDurationMinutes: number;
	webEnabled: boolean;
	webPausedUntilMs: number | null;
	webConfirmMode: "instant" | "request";
	webMinParty: number;
	webMaxParty: number;
	webLeadMinutes: number;
	webMaxDaysAhead: number;
	webChangeDeadlineMinutes: number;
	holdMinutes: number;
	arrivalMaxGroups: number | null;
	arrivalMaxCovers: number | null;
	concurrentMaxCovers: number | null;
	earlyMinPartyDays: number | null;
	holidayRule: HolidayRule;
	offlineWebGuard: "keep_last" | "notify" | "pause_same_day";
	offlineMinFreeTables: number;
	autoAssignEnabled: boolean;
	freezeMode: "auto" | "manual_confirm";
	freezeMinutesBeforeOpen: number;
	lockMinutesBeforeStart: number;
	overrunStepMinutes: number;
	autoLeaveMinutesAfterPaid: number | null;
	requestExpireHours: number;
	/** 客のページで、満席の日のキャンセル待ちを受けるか */
	waitlistEnabled: boolean;
	waitlistOfferMinutes: number;
	lateAlertMinutes: number;
};

type ById<T> = Readonly<Record<string, T>>;

/**
 * 1 日ぶんの台帳。
 *
 * reservations には、その営業日の予約のほかに «時間が重なる前後の日の予約» と
 * «この日へ動かしてくる予約» を入れてよい（一覧は serviceDate で絞る）。
 */
export type LedgerState = {
	storeId: string;
	serviceDate: string;
	timeZone: string;
	isHoliday: boolean;
	/** ここまでの変更を取り込んだ番号（change_log.seq） */
	seq: number;
	settings: LedgerSettings;
	periods: readonly (ServicePeriod & { id: string })[];
	overrides: readonly CalendarOverride[];
	durationRules: readonly DurationRule[];
	areas: readonly LedgerArea[];
	seatTypes: readonly LedgerSeatType[];
	tables: ById<LedgerTable>;
	groups: readonly LedgerTableGroup[];
	courses: ById<LedgerCourse>;
	reservations: ById<Reservation>;
	/** 予約の ID → 卓割り */
	seats: ById<readonly SeatAssignment[]>;
	/** 予約の ID → コース */
	courseLines: ById<readonly CourseLine[]>;
	blocks: ById<TableBlock>;
	waitlist: ById<WaitlistEntry>;
	sections: ById<StaffSection>;
	inbox: ById<InboxItem>;
	day: ServiceDay | null;
};

/** 1 行ずつ足す・変える・消す表 */
export type LedgerRows = {
	reservations: Reservation;
	table_blocks: TableBlock;
	waitlist: WaitlistEntry;
	service_days: ServiceDay;
	staff_sections: StaffSection;
	inbox_items: InboxItem;
};
export type LedgerRowTable = keyof LedgerRows;

export type RowPatchOp = {
	[T in LedgerRowTable]:
		| { table: T; op: "insert"; row: LedgerRows[T] }
		| { table: T; op: "update"; id: string; set: Partial<LedgerRows[T]> }
		| { table: T; op: "delete"; id: string };
}[LedgerRowTable];

export type PatchOp =
	| RowPatchOp
	/** その予約の行を全部消して、rows を入れる */
	| { table: "reservation_tables"; op: "replace"; reservationId: string; rows: readonly SeatAssignment[] }
	| { table: "reservation_courses"; op: "replace"; reservationId: string; rows: readonly CourseLine[] }
	| { table: "store_settings"; op: "update"; set: Partial<LedgerSettings> };

export type LedgerEntity =
	| "reservation"
	| "table_block"
	| "waitlist"
	| "service_day"
	| "staff_section"
	| "inbox"
	| "settings";

export type FieldChange = { from: unknown; to: unknown };
/** 履歴の項目のうち、行の項目ではないもの: ぶつかって採らなかった値（{ 項目: 値 }）。まとめて戻すときは見ない */
export const LOST_FIELD = "lost";

export const LEDGER_EVENT_KINDS = [
	"created",
	"changed",
	"submitted",
	"confirmed",
	"declined",
	"seated",
	"paid",
	"left",
	"cancelled",
	"no_show",
	"deleted",
	"undo_seat",
	"undo_pay",
	"undo_leave",
	"undo_no_show",
	"restored",
	"arrived",
	"guest_confirmed",
	"extended",
	"table_assigned",
	"table_moved",
	"table_unassigned",
	"locked",
	"unlocked",
	"notified",
	"booked",
	"closed",
	"frozen",
	"awaiting_confirm",
	"unfrozen",
	"reopened",
	"paused",
	"resumed",
	"resolved",
	"undone",
] as const;
export type LedgerEventKind = (typeof LEDGER_EVENT_KINDS)[number];

/**
 * 客の個人情報の項目。ログ・Realtime・外部へ出すときは必ず落とす。
 * 履歴（LedgerEvent.changes）には前後の値として入るので、客の情報を消すときは履歴のこの項目も消す
 */
export const PERSONAL_FIELDS = [
	"guestName",
	"guestPhoneE164",
	"guestEmail",
	"guestRequest",
	"allergies",
	"occasion",
	"staffNote",
	"answers",
] as const;
/** 客の情報を消すとき、履歴（changes）から落とす項目。ぶつかって採らなかった値にも氏名などが入りうる */
export const PERSONAL_CHANGE_KEYS: readonly string[] = [...PERSONAL_FIELDS, LOST_FIELD];

/**
 * 変更の履歴 1 件（`booking.reservation_events`）。
 *
 * changes は項目ごとの前後の値で、まとめて戻す（batch.undo）ときの材料にもなる。
 * 行を足した・消したときは `row` という 1 項目に入る（個人情報の項目は除く）。
 * 卓割りは `seats`、コースは `courseLines` という項目で、予約の履歴の中に入る。
 */
export type LedgerEvent = {
	batchId: string;
	entity: LedgerEntity;
	entityId: string;
	kind: LedgerEventKind;
	changes: Readonly<Record<string, FieldChange>>;
	actor: LedgerActor;
	/** 押した時刻。切れていた端末からの操作では、届いた時刻より前になる */
	occurredMs: number;
};

export type { SeatingMove };
