import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { cx } from "../../lib/cx";
import { defineMessages } from "../../lib/i18n";

/** 札の見え方。DB の状態に «遅れ» を足したもの。4 つの表示（タイムライン・リスト・フロア・詳細）で同じものを使う */
export type VisualStatus =
	| "hold"
	| "requested"
	| "confirmed"
	| "arrived"
	| "late"
	| "seated"
	| "paid"
	| "left"
	| "no_show"
	| "cancelled"
	| "deleted";

export const statusMessages = defineMessages<VisualStatus>(
	{
		hold: "仮予約",
		requested: "承認待ち",
		confirmed: "来店前",
		arrived: "到着済み",
		late: "{n}分遅れ",
		seated: "着席中",
		paid: "会計済み",
		left: "退店済み",
		no_show: "無断キャンセル",
		cancelled: "キャンセル",
		deleted: "誤登録",
	},
	{
		hold: "Hold",
		requested: "Pending",
		confirmed: "Booked",
		arrived: "Arrived",
		late: "{n} min late",
		seated: "Seated",
		paid: "Paid",
		left: "Left",
		no_show: "No-show",
		cancelled: "Cancelled",
		deleted: "Deleted",
	},
);

export function visualStatusOf(
	reservation: Reservation,
	nowMs: number,
	settings: Pick<LedgerState["settings"], "lateAlertMinutes">,
): { status: VisualStatus; lateMinutes: number } {
	if (reservation.status !== "confirmed") return { status: reservation.status, lateMinutes: 0 };
	if (reservation.arrivedMs !== null) return { status: "arrived", lateMinutes: 0 };
	// 客から «◯分遅れる» と聞いているなら、その時刻までは遅れに数えない
	const expectedMs = reservation.startMs + (reservation.lateMinutes ?? 0) * 60_000;
	const lateMinutes = Math.floor((nowMs - reservation.startMs) / 60_000);
	const isLate = nowMs - expectedMs >= settings.lateAlertMinutes * 60_000;
	return isLate ? { status: "late", lateMinutes } : { status: "confirmed", lateMinutes: 0 };
}

/** 札の地・枠・文字。色だけに頼らず、枠の形（破線・なし）と文字でも分かるようにする */
export const cardClass: Record<VisualStatus, string> = {
	hold: "border-dashed border-(--st-hold-line) bg-(--st-hold-bg) text-(--st-hold-ink)",
	requested: "border-danger bg-(--st-conf-bg) text-(--st-conf-ink)",
	confirmed: "border-(--st-conf-line) bg-(--st-conf-bg) text-(--st-conf-ink)",
	arrived: "border-2 border-(--st-seat-line) bg-(--st-conf-bg) text-(--st-conf-ink)",
	late: "border-(--st-late-line) bg-(--st-late-bg) text-(--st-late-ink)",
	seated: "border-(--st-seat-line) bg-(--st-seat-bg) text-(--st-seat-ink)",
	paid: "border-(--st-paid-line) bg-(--st-paid-bg) text-(--st-paid-ink)",
	left: "border-(--st-left-line) bg-(--st-left-bg) text-(--st-left-ink)",
	no_show: "border-(--st-left-line) bg-(--st-left-bg) text-(--st-left-ink)",
	cancelled: "border-(--st-left-line) bg-(--st-left-bg) text-(--st-left-ink)",
	deleted: "border-(--st-left-line) bg-(--st-left-bg) text-(--st-left-ink)",
};
/**
 * 一覧と詳細に置くステータスのラベル。大きさと角丸は全ステータスで同じにし、台帳の札と同じ色で塗る。
 * 件数がいちばん多い «来店前» は、枠も太字も付けずに灰色で示し、対応が必要なステータスだけが目に入るようにする。
 */
export const tagClass: Record<VisualStatus, string> = {
	hold: "border border-dashed border-(--st-hold-line) bg-(--st-hold-bg) font-medium text-(--st-hold-ink)",
	requested: "border border-danger bg-surface font-medium text-danger",
	confirmed: "bg-surface-2 font-normal text-ink-3",
	arrived: "border border-(--st-seat-line) bg-surface font-medium text-(--st-seat-ink)",
	late: "bg-(--st-late-bg) font-medium text-(--st-late-ink)",
	seated: "bg-(--st-seat-bg) font-medium text-(--st-seat-ink)",
	paid: "bg-(--st-paid-bg) font-medium text-(--st-paid-ink)",
	left: "bg-surface-3 font-medium text-ink-2",
	no_show: "bg-surface-3 font-medium text-ink-2",
	cancelled: "bg-surface-3 font-medium text-ink-2",
	deleted: "bg-surface-3 font-medium text-ink-2",
};
export const nameClass = (status: VisualStatus) =>
	cx((status === "no_show" || status === "cancelled" || status === "deleted") && "line-through");

/** 台帳の下に出す凡例。よく見る 6 つだけ */
export const LEGEND: readonly VisualStatus[] = ["confirmed", "requested", "late", "seated", "paid", "left"];
