/**
 * #2194 予約のステータスと、動かしてよい向き（正本）。
 *
 * 【設計】台帳の画面・POS・AI・客のリンクのどこから押しても同じ規則で動かすため、
 * 遷移表は API だけでなく画面もここを読む（押せないボタンを出さない）。
 * オフラインの端末も同じ表で先に画面へ反映し、つながったら API が同じ表で確かめ直す。
 */

export const RESERVATION_STATUSES = [
	"hold",
	"requested",
	"confirmed",
	"seated",
	"paid",
	"left",
	"cancelled",
	"no_show",
	"deleted",
] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export const RESERVATION_ACTIONS = [
	"submit",
	"confirm",
	"decline",
	"seat",
	"pay",
	"leave",
	"cancel",
	"no_show",
	"delete",
	"undo_seat",
	"undo_pay",
	"undo_leave",
	"undo_no_show",
	"restore",
] as const;
export type ReservationAction = (typeof RESERVATION_ACTIONS)[number];

type Transition = { from: readonly ReservationStatus[]; to: ReservationStatus };

export const RESERVATION_TRANSITIONS: Readonly<Record<ReservationAction, Transition>> = {
	// 店の返事を待つ店（web_confirm_mode = 'request'）では、入力が終わった仮押さえは «返事待ち» になる
	submit: { from: ["hold"], to: "requested" },
	confirm: { from: ["hold", "requested"], to: "confirmed" },
	decline: { from: ["requested"], to: "cancelled" },
	seat: { from: ["confirmed"], to: "seated" },
	pay: { from: ["seated"], to: "paid" },
	// POS の無い店は «会計済み» を通らずに退店する
	leave: { from: ["seated", "paid"], to: "left" },
	cancel: { from: ["hold", "requested", "confirmed"], to: "cancelled" },
	no_show: { from: ["confirmed"], to: "no_show" },
	delete: { from: ["requested", "confirmed", "seated", "cancelled", "no_show"], to: "deleted" },
	// 押し間違いの取り消し
	undo_seat: { from: ["seated"], to: "confirmed" },
	undo_pay: { from: ["paid"], to: "seated" },
	undo_leave: { from: ["left"], to: "seated" },
	undo_no_show: { from: ["no_show"], to: "confirmed" },
	restore: { from: ["cancelled"], to: "confirmed" },
};

/** 卓を押さえているステータス。空席の計算・重なりの検査はこれだけを数える */
export const OCCUPYING_STATUSES: readonly ReservationStatus[] = ["hold", "requested", "confirmed", "seated", "paid"];

export function isOccupying(status: ReservationStatus): boolean {
	return OCCUPYING_STATUSES.includes(status);
}

export type ActionContext = {
	status: ReservationStatus;
	/** 予約の開始（エポックミリ秒） */
	startAtMs: number;
	nowMs: number;
	/** グルメサイトが原本を持つ予約か */
	isFromMedia: boolean;
};

export type ActionRejection = "invalid_transition" | "before_start" | "media_owned";

/** 押せるなら null、押せないなら理由 */
export function rejectAction(action: ReservationAction, ctx: ActionContext): ActionRejection | null {
	if (!RESERVATION_TRANSITIONS[action].from.includes(ctx.status)) return "invalid_transition";
	// まだ来る時刻になっていない客を «来なかった» にしない
	if (action === "no_show" && ctx.nowMs < ctx.startAtMs) return "before_start";
	// サイトが原本の予約を «誤登録» として消すと、サイト側にだけ予約が残る。取消で伝える
	if (action === "delete" && ctx.isFromMedia) return "media_owned";
	return null;
}

export function availableActions(ctx: ActionContext): ReservationAction[] {
	return RESERVATION_ACTIONS.filter((action) => rejectAction(action, ctx) === null);
}
