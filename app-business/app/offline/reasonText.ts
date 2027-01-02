import type { MoveProposal } from "@shared/domain/availability";
import type { LedgerReason, LedgerReasonCode, LedgerWarning } from "@shared/domain/ledger/reasons";
import type { LedgerState } from "@shared/domain/ledger/types";
import { toServiceTime } from "@shared/domain/serviceDate";
import { useCallback } from "react";
import { defineMessages, useT } from "../lib/i18n";
import { formatMinute } from "../lib/time";

/**
 * 台帳の «できない理由» を、店の人に見せる 1 文にする。画面ごとに書かない（同じ理由が画面で違う文になる）。
 * 書き方: 何が起きているか + 相手の名前や時刻。«エラー» «失敗» で終わらせない。
 */
export const reasonMessages = defineMessages<
	LedgerReasonCode | "permission_denied" | "not_loaded" | "forbidden" | "id_reused" | "unsupported_version"
>(
	{
		web_closed: "この時間帯はネット予約の受付対象外です",
		party_out_of_range: "{party}名は受付可能な人数の範囲外です",
		too_far: "予約の受付を開始していない日です",
		closed_day: "この日は休業日です",
		outside_hours: "営業時間外です",
		course_unavailable: "このコースは、この日時と人数では選択できません",
		course_cutoff: "このコースの予約締切を過ぎています",
		course_sold_out: "このコースは、この日の予定数に達しました",
		too_late: "予約の受付締切を過ぎています",
		arrival_limit: "同じ時刻の来店組数が上限を超えます",
		concurrent_limit: "店内の人数が上限を超えます",
		early_min_party: "この席は、受付開始からしばらくの間は大人数の予約に限定しています",
		private_hire: "この時間帯は貸切です",
		private_hire_conflict: "ほかの予約があるため、貸切にできません",
		kept_for_store: "店舗用に確保している席です",
		no_table_for_party: "{party}名で利用できる卓がありません",
		full: "この時間帯は満席です",
		moves_unconfirmed: "{others}の席を移すと受けられます。移動する内容を確認してから登録してください",
		moves_changed: "確認した後に配席が変わったため、登録していません。最新の内容を確認してください",
		moves_offline: "通信が切れている間は、ほかの予約の席を移して登録することはできません",
		not_found: "この予約は見つかりません。ほかの端末で削除された可能性があります",
		already_exists: "同じ内容がすでに登録されています",
		invalid_input: "入力内容に不足があります",
		wrong_service_date: "選択中の日付と、予約の日付が異なります",
		invalid_transition: "現在のステータスでは操作できません",
		before_start: "{time} 以降に操作できます",
		media_owned: "グルメサイトの予約内容には反映されません",
		not_editable: "終了した予約は変更できません",
		merged_away:
			"重複した予約の統合でキャンセルした予約のため、変更を保存していません。統合で残した{others}を開いて変更してください",
		change_deadline_passed: "変更の締切を過ぎています",
		payment_open: "お支払いの処理が完了していないため、削除できません",
		payment_settled: "キャンセル料を受領済みです。先に返金してください",
		payment_released: "カードの登録が解除されています。お客様に再登録を依頼してください",
		table_inactive: "{tables} は使用停止中の卓です",
		table_required: "卓を選択してください",
		table_occupied: "{tables} は{others}と重複します",
		table_blocked: "{tables} は、この時間帯はブロックされています{note}",
		over_capacity: "{tables} は{max}名までです",
		under_min_party: "{tables} は{min}名以上の卓です",
		tables_not_joinable: "{tables} は、連結して利用する設定になっていません",
		turnover_short: "準備時間が不足しています。{others}と時刻が近接しています",
		seat_type_mismatch: "お客様のご希望と異なる席種です",
		not_movable: "{others}は移動できません",
		plan_stale: "配席案の作成後に卓が変更されました。再度作成してください",
		blocks_reservations: "この時間帯には{others}が登録されています",
		unassigned_remaining: "未配席の予約が {count}件あります",
		open_reservations: "完了していない予約が {count}件あります",
		day_state: "この日の配席の状態は、すでに変更されています。画面の表示を確認してください",
		waitlist_closed: "このキャンセル待ちは、すでに終了しています",
		duplicate_guest: "同じ電話番号の予約が、この日にすでに登録されています",
		batch_not_found: "元に戻す対象の操作が見つかりません",
		batch_changed: "その後に変更があったため、元に戻せません",
		permission_denied: "現在の役割では操作できません。店長に依頼してください",
		forbidden: "この操作の権限がありません",
		not_loaded: "台帳を読み込んでいます。しばらくしてから操作してください",
		id_reused: "同じ操作を重複して受信しました",
		unsupported_version: "画面のバージョンが古いため、送信できませんでした。再読み込みしてから、再送信してください",
	},
	{
		full: "Fully booked at this time",
		invalid_input: "some details are missing",
		not_loaded: "Still loading. Try again in a moment.",
		forbidden: "You don't have permission to do this",
		table_occupied: "{tables} overlaps {others}",
		table_blocked: "{tables} is unavailable at this time{note}",
		over_capacity: "{tables} seats up to {max}",
		no_table_for_party: "No table for {party}",
		outside_hours: "Outside opening hours",
		permission_denied: "Your role can't do this",
	},
);

const guestWords = defineMessages(
	{
		guest: "{name}様（{time}）",
		unnamed: "{time} の予約",
		and: "と",
		noteOf: "（{note}）",
		coded: "予約（予約番号 {code}）",
		mediaRefused:
			"グルメサイトから登録された予約のため、この操作はできません。キャンセルする場合は「予約をキャンセルする」を選択してください",
	},
	{
		guest: "{name} ({time})",
		unnamed: "the {time} booking",
		and: " and ",
		noteOf: " ({note})",
		coded: "booking {code}",
	},
);

type AnyReason = LedgerReason | LedgerWarning | { code: string; details?: object };

/** omitsTables: 卓の名前をすぐ横に出している所（卓の一覧）では、文の頭の «T4 は» を省く */
export type ReasonTextOptions = { omitsTables?: boolean };

/** `const reasonText = useReasonText(); reasonText(result.reason, state)` */
export function useReasonText(): (reason: AnyReason, state: LedgerState | null, options?: ReasonTextOptions) => string {
	const t = useT(reasonMessages);
	const words = useT(guestWords);
	return useCallback(
		(reason, state, { omitsTables = false } = {}) => {
			// 日時の変更は店舗の判断で進められるが、削除と取消の復元はできない。同じ理由でも、伝えることが違う
			if (reason.code === "media_owned" && "canOverride" in reason && !reason.canOverride) return words("mediaRefused");
			const details = (reason.details ?? {}) as Record<string, unknown>;
			const time = (ms: unknown) =>
				state && typeof ms === "number"
					? formatMinute(toServiceTime(new Date(ms), state.timeZone, state.settings.dayEndHour).minute)
					: "";
			const list = (key: string) => (Array.isArray(details[key]) ? (details[key] as string[]) : []);
			const guest = (id: string) => {
				const row = state?.reservations[id];
				if (!row) return "";
				return row.guestName
					? // 姓と名の間で行が変わると、2 人いるように見える
						words("guest", { name: row.guestName.replaceAll(" ", "\u00a0"), time: time(row.startMs) })
					: words("unnamed", { time: time(row.startMs) });
			};
			const startOf = (id: string) => state?.reservations[id]?.startMs ?? Number.POSITIVE_INFINITY;
			const proposal = details.moveProposal as MoveProposal | null | undefined;
			const movedIds = proposal?.moves.map((move) => move.reservationId) ?? [];
			const others = [...list("reservationIds"), ...list("seatedIds"), ...list("confirmedIds"), ...movedIds].sort(
				(a, b) => startOf(a) - startOf(b),
			);
			const named = others.slice(0, 2).map(guest).filter(Boolean).join(words("and"));
			const note = list("blockIds")
				.map((id) => state?.blocks[id]?.reason)
				.find(Boolean);
			const code = reason.code in reasonMessages.ja ? (reason.code as LedgerReasonCode) : "invalid_transition";
			const tables = list("tableIds")
				.map((id) => state?.tables[id]?.name ?? "")
				.filter(Boolean)
				.join("・");
			const text = t(code, {
				party: Number(details.partySize ?? 0),
				max: Number(details.maxParty ?? 0),
				min: Number(details.minParty ?? 0),
				count: others.length,
				time: time(details.startMs),
				tables: omitsTables ? "" : tables,
				// 統合で残した予約は、別の日の予約のことがある。台帳に無くても、予約番号で探せるようにする
				others: named || (details.code ? words("coded", { code: String(details.code) }) : t("not_found")),
				note: note ? words("noteOf", { note }) : "",
			});
			return omitsTables ? text.replace(/^\s*(は\s*)?/, "") : text;
		},
		[t, words],
	);
}
