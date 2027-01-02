/**
 * #2194 台帳への操作（command）の型と、操作ごとに要る権限。
 *
 * 【設計】
 * - 新しい行の ID と予約番号は **command に入れて送る**。端末が先に見せた予約と、サーバーが書いた
 *   予約が同じ行になるようにするため（切れている間に作った予約も、そのままの ID で届く）。
 * - どの入口から来たか（channel）と、誰が押したか（actor）は command に入れず ctx で渡す。
 *   端末の申告で «店の人» を名乗れないようにするため。
 * - 既にある行を変える操作は base（何を見て押したか）を付ける。古くなった操作の扱いは merge.ts。
 */
import type { MoveProposal } from "../availability";
import type { BusinessPermission } from "../permissions";
import type { ReservationAction } from "../reservationStatus";
import type { CancelledBy, LedgerSettings, LockKind, ReservationSource, WaitlistEntry } from "./types";

/** 予約の «客に聞く・店が書く» 項目 */
export type ReservationDetails = {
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
	lateMinutes: number | null;
	takenByStaffId: string | null;
	billAmount: number | null;
};

export type CourseOrder = { courseId: string; quantity: number; note?: string | null };

/** 変えると席の取り直しが要る項目 */
export type ReservationSchedule = {
	startMs: number;
	durationMinutes: number;
	partySize: number;
	childCount: number;
	seatTypeId: string | null;
	isPrivateHire: boolean;
	courses: readonly CourseOrder[];
};

export type ReservationChanges = Partial<ReservationDetails & ReservationSchedule>;
export type ReservationField = keyof ReservationDetails | keyof ReservationSchedule;

/** 何を見て押したか。values には «直した項目の、直す前の値» を入れる */
export type CommandBase = {
	lockNo: number;
	values?: ReservationChanges & { tableIds?: readonly string[] };
};

/**
 * 別の予約とぶつかったときにどうするか。
 * - reject: 断って、ぶつかった相手と «動かせば入る案» を返す（既定）
 * - displace: 相手を別の卓へ動かす。着席済みと卓を固定した予約は動かさない
 * - overlap: 分かって重ねる
 * - force: 目の前に客がいる。相手を動かし、動かせなければ重ねて受信箱で知らせる
 */
export const ON_CONFLICT = ["reject", "displace", "overlap", "force"] as const;
export type OnConflict = (typeof ON_CONFLICT)[number];

/** アレルギー 1 件に登録できる文字数 */
export const MAX_ALLERGY_LENGTH = 100;

export type ReservationCreate = {
	type: "reservation.create";
	id: string;
	code: string;
	source: ReservationSource;
	startMs: number;
	partySize: number;
	childCount?: number;
	/** 省くとコース・人数・時間帯の規則で決まる */
	durationMinutes?: number | null;
	details?: Partial<ReservationDetails>;
	seatTypeId?: string | null;
	courses?: readonly CourseOrder[];
	isPrivateHire?: boolean;
	/** 入力が終わるまでの仮押さえとして作る */
	hold?: boolean;
	/** いつもの長さで入らないときは、店の決めた短い滞在でよい（客に見せて選んでもらったとき） */
	acceptsShortStay?: boolean;
	/** 店の人が卓を選んだとき。省くと自動 */
	tableIds?: readonly string[] | null;
	onConflict?: OnConflict;
	lockTable?: boolean;
	/** 配席の確定後に、スタッフが確認した席の移動（#2302）。判定が返した moveProposal をそのまま入れる */
	confirmedMoves?: MoveProposal | null;
	sourceMedia?: string | null;
	externalId?: string | null;
	sourceDishMediaId?: string | null;
	entryLinkId?: string | null;
	referredFromStoreId?: string | null;
	/** 通信が切れている間に «折り返し連絡» として受けた（#2368）。お客様への電話を、受付管理の要対応に残す */
	needsCallback?: boolean;
	/** 規則を超えて受ける理由。空なら超えない */
	override?: string | null;
};

export type ReservationUpdate = {
	type: "reservation.update";
	id: string;
	changes: ReservationChanges;
	/** reservation.create と同じ。客が仮押さえの日時を選び直したとき */
	acceptsShortStay?: boolean;
	base?: CommandBase;
	override?: string | null;
};

export type ReservationStatusCommand = {
	type: "reservation.action";
	id: string;
	action: ReservationAction;
	base?: CommandBase;
	/** seat: 実際に座った卓（省くと予約の卓） */
	tableIds?: readonly string[] | null;
	onConflict?: OnConflict;
	/** cancel / decline */
	cancelledBy?: CancelledBy;
	cancelReason?: string | null;
	/** pay / leave */
	billAmount?: number | null;
};

export type ReservationMark = {
	type: "reservation.mark";
	id: string;
	/** arrived: 店に着いた（席はまだ）/ guest_confirmed: 前日の確認に答えた */
	mark: "arrived" | "guest_confirmed";
	isOn: boolean;
	base?: CommandBase;
};

export type ReservationExtend = {
	type: "reservation.extend";
	id: string;
	endMs: number;
	onConflict?: OnConflict;
	base?: CommandBase;
};

/** 何件もの予約をまとめて動かす。中身は planMoveMany（bulk.ts）が作り、店の人が見てから送る */
export type ReservationMoveMany = {
	type: "reservation.move_many";
	/** from が今と違えば «見せた一覧が古い» として、全部断る */
	moves: readonly {
		id: string;
		from: { startMs: number; tableIds: readonly string[] };
		to: { startMs: number; tableIds: readonly string[] };
	}[];
	override?: string | null;
};

export type SeatingAssign = {
	type: "seating.assign";
	reservationId: string;
	tableIds: readonly string[];
	/** 時刻も一緒に動かす（タイムラインで斜めに動かしたとき） */
	startMs?: number;
	onConflict?: OnConflict;
	/** 省くと、店の人が動かした予約は卓を固定する */
	lock?: boolean;
	override?: string | null;
	base?: CommandBase;
};
export type SeatingSwap = {
	type: "seating.swap";
	reservationIds: readonly [string, string];
	onConflict?: OnConflict;
	override?: string | null;
};
export type SeatingUnassign = { type: "seating.unassign"; reservationId: string; base?: CommandBase };
export type SeatingLock = { type: "seating.lock"; reservationId: string; lock: LockKind; base?: CommandBase };
/** 自動配席の案をまとめて当てる。from が今と違えば «案が古い» として断る */
export type SeatingApplyPlan = {
	type: "seating.apply_plan";
	moves: readonly { reservationId: string; from: readonly string[]; to: readonly string[] }[];
};

export type BlockAdd = {
	type: "block.add";
	blocks: readonly { id: string; tableId: string | null; startMs: number; endMs: number }[];
	reason?: string | null;
	seriesId?: string | null;
	onConflict?: OnConflict;
};
export type BlockRemove = { type: "block.remove"; ids: readonly string[] };

export type WalkInSeat = {
	type: "walk_in.seat";
	id: string;
	code: string;
	partySize: number;
	childCount?: number;
	tableIds?: readonly string[] | null;
	durationMinutes?: number | null;
	details?: Partial<ReservationDetails>;
	seatTypeId?: string | null;
	onConflict?: OnConflict;
	/** 店頭の待ちから通したとき */
	waitlistId?: string | null;
	override?: string | null;
};

export type WaitlistAdd = {
	type: "waitlist.add";
	entry: Pick<WaitlistEntry, "id" | "kind" | "partySize" | "guestName"> &
		Partial<
			Pick<
				WaitlistEntry,
				| "desiredFromMs"
				| "desiredToMs"
				| "guestId"
				| "guestPhoneE164"
				| "guestEmail"
				| "guestLanguage"
				| "seatTypeId"
				| "courseId"
			>
		>;
};
/** 空いた・順番が来たと知らせる */
export type WaitlistNotify = {
	type: "waitlist.notify";
	id: string;
	/** キャンセル待ちの客のために、返事の期限までこの時刻の席を押さえる。空いていなければ断る */
	offer?: { reservationId: string; code: string; startMs: number } | null;
};
/** 押さえてもらった席を客が受ける */
export type WaitlistAccept = { type: "waitlist.accept"; id: string };
/** キャンセル待ちから予約にする。予約そのものは reservation.create と同じ判定を通る */
export type WaitlistBook = { type: "waitlist.book"; id: string; reservation: Omit<ReservationCreate, "type"> };
/** 客のページのキャンセル待ちを受ける・止める */
export type WaitlistReception = { type: "waitlist.reception"; isOn: boolean };
export type WaitlistClose = { type: "waitlist.close"; id: string; status: "left" | "expired" };

export type DayFreeze = { type: "day.freeze"; override?: string | null };
export type DayAwaitConfirm = { type: "day.await_confirm" };
export type DayUnfreeze = { type: "day.unfreeze" };
/** 1 日を閉じる。残っている予約をどうするかを選ぶ（選ばなければ断って一覧を返す） */
export type DayClose = {
	type: "day.close";
	leaveSeated?: boolean;
	markNoShow?: boolean;
};
export type DayReopen = { type: "day.reopen" };
/** 固めたあとに変わった所を «確かめた» にする。固めたままで、前回の控えだけを新しくする */
export type DayReview = { type: "day.review" };
/** 自動で固めるか、店長が確かめてから固めるか。店の設定なので、ほかの日にも効く */
export type DayFreezeMode = { type: "day.freeze_mode"; mode: LedgerSettings["freezeMode"] };

export type SectionSet = {
	type: "section.set";
	id: string;
	staffId: string;
	servicePeriodId: string | null;
	tableIds: readonly string[];
};
/** ネット受付を «この時刻まで» 止める。null で戻す */
export type ReceptionPause = { type: "reception.pause"; untilMs: number | null };
export type InboxResolve = { type: "inbox.resolve"; id: string };
/** «見た» を取り消して、もう一度みんなの目に入るようにする */
export type InboxReopen = { type: "inbox.reopen"; id: string };
/** 1 回の操作の変更をまとめて元に戻す */
export type BatchUndo = {
	type: "batch.undo";
	batchId: string;
	/** その後に別の人が変えた項目は飛ばして、戻せる所だけ戻す */
	partial?: boolean;
};

export type LedgerCommand =
	| ReservationCreate
	| ReservationUpdate
	| ReservationStatusCommand
	| ReservationMark
	| ReservationExtend
	| ReservationMoveMany
	| SeatingAssign
	| SeatingSwap
	| SeatingUnassign
	| SeatingLock
	| SeatingApplyPlan
	| BlockAdd
	| BlockRemove
	| WalkInSeat
	| WaitlistAdd
	| WaitlistNotify
	| WaitlistAccept
	| WaitlistBook
	| WaitlistClose
	| WaitlistReception
	| DayFreeze
	| DayAwaitConfirm
	| DayUnfreeze
	| DayClose
	| DayReopen
	| DayReview
	| DayFreezeMode
	| SectionSet
	| ReceptionPause
	| InboxResolve
	| InboxReopen
	| BatchUndo;
export type LedgerCommandType = LedgerCommand["type"];

const PERMISSION_BY_TYPE: Readonly<Record<LedgerCommandType, BusinessPermission>> = {
	"reservation.create": "reservation:write",
	"reservation.update": "reservation:write",
	"reservation.action": "reservation:write",
	"reservation.mark": "reservation:write",
	"reservation.extend": "seating:write",
	"reservation.move_many": "seating:write",
	"seating.assign": "seating:write",
	"seating.swap": "seating:write",
	"seating.unassign": "seating:write",
	"seating.lock": "seating:write",
	"seating.apply_plan": "seating:write",
	"block.add": "seating:write",
	"block.remove": "seating:write",
	"walk_in.seat": "reservation:write",
	"waitlist.add": "reservation:write",
	"waitlist.notify": "reservation:write",
	"waitlist.accept": "reservation:write",
	"waitlist.book": "reservation:write",
	"waitlist.close": "reservation:write",
	"waitlist.reception": "reception:pause",
	"day.freeze": "seating:freeze",
	"day.await_confirm": "seating:freeze",
	"day.unfreeze": "seating:freeze",
	"day.close": "seating:freeze",
	"day.reopen": "seating:freeze",
	"day.review": "seating:freeze",
	"day.freeze_mode": "seating:freeze",
	"section.set": "seating:write",
	"reception.pause": "reception:pause",
	"inbox.resolve": "reservation:write",
	"inbox.reopen": "reservation:write",
	"batch.undo": "reservation:write",
};
const PERMISSION_BY_ACTION: Partial<Record<ReservationAction, BusinessPermission>> = {
	cancel: "reservation:cancel",
	decline: "reservation:cancel",
	restore: "reservation:cancel",
	delete: "reservation:delete",
};

export const LEDGER_COMMAND_TYPES = Object.keys(PERMISSION_BY_TYPE) as LedgerCommandType[];

/** その操作に要る権限。1 つの口（/mutations）にいろいろな操作が来るので、口ではなく操作ごとに見る */
export function permissionFor(command: LedgerCommand): BusinessPermission {
	if (command.type === "reservation.action") {
		return PERMISSION_BY_ACTION[command.action] ?? PERMISSION_BY_TYPE[command.type];
	}
	return PERMISSION_BY_TYPE[command.type];
}

/** その操作が変えようとしている、既にある予約 */
export function targetReservationId(command: LedgerCommand): string | null {
	switch (command.type) {
		case "reservation.update":
		case "reservation.action":
		case "reservation.mark":
		case "reservation.extend":
			return command.id;
		case "seating.assign":
		case "seating.unassign":
		case "seating.lock":
			return command.reservationId;
		default:
			return null;
	}
}
