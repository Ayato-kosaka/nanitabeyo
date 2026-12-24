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
	LedgerReasonCode | "permission_denied" | "not_loaded" | "forbidden" | "id_reused"
>(
	{
		web_closed: "この時間はネットで受けていません",
		party_out_of_range: "{party}名は受けられる人数の外です",
		too_far: "まだ受け付けていない日です",
		closed_day: "この日は休みです",
		outside_hours: "営業時間の外です",
		course_unavailable: "このコースは、この日時と人数では選べません",
		course_cutoff: "このコースの締め切りを過ぎています",
		course_sold_out: "このコースは、この日の分が終わりました",
		too_late: "受付の締め切りを過ぎています",
		arrival_limit: "同じ時刻に来る組が多く、上限を超えます",
		concurrent_limit: "店の中の人数が上限を超えます",
		early_min_party: "この席は、早い時期は大人数だけを受けています",
		private_hire: "この時間は貸切です",
		private_hire_conflict: "ほかの予約があるので貸切にできません",
		kept_for_store: "店のために残している席です",
		no_table_for_party: "{party}名が座れる卓がありません",
		full: "この時間は満席です",
		not_found: "この予約はもうありません。ほかの端末で消されたようです",
		already_exists: "同じものがもう入っています",
		invalid_input: "入力に足りない所があります",
		wrong_service_date: "選んでいる日と、予約の日が違います",
		invalid_transition: "いまの状態からは押せません",
		before_start: "{time} を過ぎてから押せます",
		media_owned: "グルメサイトから入った予約は消せません。取消を押してください",
		not_editable: "終わった予約は直せません",
		change_deadline_passed: "変更の締め切りを過ぎています",
		payment_open: "お金のやり取りが終わっていないので消せません",
		payment_settled: "キャンセル料を受け取っています。先に返金してください",
		payment_released: "カードの登録が外れています。もう一度登録してもらってください",
		table_inactive: "{tables} は使わない設定の卓です",
		table_required: "卓を選んでください",
		table_occupied: "{tables} は{others}と重なります",
		table_blocked: "{tables} は使えない時間です{note}",
		over_capacity: "{tables} は{max}名までです",
		under_min_party: "{tables} は{min}名からの卓です",
		tables_not_joinable: "{tables} は、つなげて使う設定になっていません",
		turnover_short: "片付けの時間が足りません。{others}と近い時刻です",
		seat_type_mismatch: "お客様の希望と違う席です",
		not_movable: "{others}は動かせません",
		plan_stale: "案を作ったあとに卓が変わりました。もう一度案を出してください",
		blocks_reservations: "この時間には{others}が入っています",
		unassigned_remaining: "卓が決まっていない予約が {count} 件あります",
		open_reservations: "まだ終わっていない予約が {count} 件あります",
		day_state: "この日はもう締めています",
		waitlist_closed: "この待ちは、もう終わっています",
		duplicate_guest: "同じ電話番号の予約が、この日にもうあります",
		batch_not_found: "元に戻せる操作が見つかりません",
		batch_changed: "そのあとに変わった所があるので、元に戻せません",
		permission_denied: "いまの役割ではできません。店長に頼んでください",
		forbidden: "この操作をする権限が外れています",
		not_loaded: "台帳を読み込んでいます。少し待ってから押してください",
		id_reused: "同じ操作が 2 回届きました",
	},
	{
		full: "Fully booked at this time",
		table_occupied: "{tables} overlaps {others}",
		table_blocked: "{tables} is unavailable at this time{note}",
		over_capacity: "{tables} seats up to {max}",
		no_table_for_party: "No table for {party}",
		outside_hours: "Outside opening hours",
		permission_denied: "Your role can't do this",
	},
);

const guestWords = defineMessages(
	{ guest: "{name}様（{time}）", unnamed: "{time} の予約", and: "と", noteOf: "（{note}）" },
	{ guest: "{name} ({time})", unnamed: "the {time} booking", and: " and ", noteOf: " ({note})" },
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
			const others = [...list("reservationIds"), ...list("seatedIds"), ...list("confirmedIds")].sort(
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
				others: named || t("not_found"),
				note: note ? words("noteOf", { note }) : "",
			});
			return omitsTables ? text.replace(/^\s*(は\s*)?/, "") : text;
		},
		[t, words],
	);
}
