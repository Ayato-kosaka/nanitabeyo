import type { LedgerState } from "@shared/domain/ledger/types";
import { useT } from "../../../lib/i18n";
import { formatMinute, formatTime } from "../../../lib/time";
import { useReasonText, type PreviewResult } from "../../../offline";
import { Button, Field, Notice, Select } from "../../../ui";
import { ledgerMessages } from "../messages";
import { tableNames } from "../tableSet";
import { useGuestLabel } from "../useGuestLabel";
import type { BookingDraft } from "./draft";
import { bookingMessages } from "./messages";
import { MoveTable } from "./MoveTable";
import { othersMoved, proposalOf, seatsAfter, type Alternative, type OfflineAnswer, type Placement } from "./placement";

const AUTO = "auto";
const LONGEST_STAY = 360;

/** 人数と時刻を決めた瞬間に出す 1 つの答え。入るなら卓、入らないなら理由と «入れる方法» */
export function SeatResult({
	state,
	draft,
	placement,
	preview,
	offline,
	reservationId,
	onChange,
	isTableHidden = false,
}: {
	state: LedgerState;
	draft: BookingDraft;
	placement: Placement;
	/** 送ったらどうなるか */
	preview: PreviewResult;
	reservationId: string;
	/** 切れている間だけ */
	offline: OfflineAnswer | null;
	onChange: (patch: Partial<BookingDraft>) => void;
	/** 卓を別の所で選ばせる画面（直すとき） */
	isTableHidden?: boolean;
}) {
	const t = useT(bookingMessages);
	const shared = useT(ledgerMessages);
	const reasonText = useReasonText();
	const guestLabel = useGuestLabel();
	const { judged, startMs, alternatives, looseHeld } = placement;
	const time = (ms: number) => formatTime(ms, state.timeZone, state.settings.dayEndHour);
	const seatedAt = seatsAfter(preview, reservationId);
	const isPlaced = preview.ok && seatedAt.length > 0;
	const proposal = proposalOf(preview);
	const endMs = (preview.ok && preview.after.reservations[reservationId]?.endMs) || placement.endMs;
	// 席を空けるために動く予約。保存してから驚かせない
	const moves = othersMoved(state, preview, reservationId).map(({ row, from, to }) =>
		t("willMove", {
			name: guestLabel(row),
			from: tableNames(state, from) || shared("unassigned"),
			to: tableNames(state, to) || shared("unassigned"),
		}),
	);
	const reason = !preview.ok
		? reasonText(preview.reason, state)
		: judged.reason && !isPlaced
			? reasonText({ code: judged.reason, details: { partySize: draft.partySize, startMs } }, state)
			: null;
	const range = t("willSeatTime", {
		from: time(startMs),
		to: time(endMs),
		n: Math.round((endMs - startMs) / 60_000),
	});
	const step = state.settings.slotMinutes;
	return (
		<div className="flex flex-col gap-3">
			<div aria-live="polite" data-testid="seat-result" data-placed={isPlaced} className="flex flex-col gap-3">
				{/* 切れている間は «電話でどう答えるか» が先。手元の空きは、もう埋まっているかもしれない */}
				{offline && (
					<Notice tone={OFFLINE_TONE[offline]} title={t(OFFLINE_TITLE[offline])}>
						{t(OFFLINE_BODY[offline])}
					</Notice>
				)}
				<Notice
					tone={!isPlaced ? "warn" : offline ? "neutral" : "ok"}
					title={
						isPlaced
							? t(offline ? "offlineSeat" : "willSeat", { table: tableNames(state, seatedAt) })
							: proposal
								? t("needsMoves", { table: tableNames(state, proposal.tableIds) })
								: preview.ok
									? t("willWait")
									: (reason ?? undefined)
					}>
					{isPlaced ? (
						<>
							{range}
							{moves.map((text) => (
								<span key={text} className="block">
									{text}
								</span>
							))}
						</>
					) : proposal ? (
						<>
							{range}
							<MoveTable state={state} moves={proposal.moves} />
						</>
					) : preview.ok ? (
						reason
					) : undefined}
				</Notice>
				{!isPlaced && looseHeld > 0 && <p className="text-note text-ink-2">{t("looseHeld", { n: looseHeld })}</p>}
				{!isPlaced && <SeatWays state={state} alternatives={alternatives} onChange={onChange} />}
			</div>
			<div className="grid grid-cols-2 gap-3">
				{!isTableHidden && (
					<Field label={t("table")}>
						<Select
							value={draft.tableId ?? AUTO}
							onChange={(next) => onChange({ tableId: next === AUTO ? null : next })}
							options={[
								{ value: AUTO, label: t("auto") },
								...Object.values(state.tables)
									.filter((row) => row.isActive)
									.sort((a, b) => a.sortOrder - b.sortOrder)
									.map((row) => ({ value: row.id, label: `${row.name}（${t("people", { n: row.maxParty })}）` })),
							]}
						/>
					</Field>
				)}
				<Field label={t("stay")}>
					<Select
						value={draft.durationMinutes === null ? AUTO : String(draft.durationMinutes)}
						onChange={(next) => onChange({ durationMinutes: next === AUTO ? null : Number(next) })}
						options={[
							{ value: AUTO, label: t("stayAuto") },
							...staysOf(step, draft.durationMinutes).map((minutes) => ({
								value: String(minutes),
								label: t("minutes", { n: minutes }),
							})),
						]}
					/>
				</Field>
			</div>
		</div>
	);
}

/** 入らないときの、別の登録方法（前後の時刻・短い滞在・ほかの席）。押すと入力欄がその値になる */
export function SeatWays({
	state,
	alternatives,
	onChange,
}: {
	state: LedgerState;
	alternatives: readonly Alternative[];
	onChange: (patch: Partial<BookingDraft>) => void;
}) {
	const t = useT(bookingMessages);
	if (alternatives.length === 0) return null;
	const apply = (way: Alternative) => {
		if (way.kind === "time") onChange({ minute: way.minute, tableId: null });
		else if (way.kind === "stay") onChange({ durationMinutes: way.durationMinutes, tableId: null });
		else onChange({ seatTypeId: way.seatTypeId, tableId: null });
	};
	const labelOf = (way: Alternative) =>
		way.kind === "time"
			? t("wayTime", { time: formatMinute(way.minute) })
			: way.kind === "stay"
				? t("wayStay", { n: way.durationMinutes })
				: t("waySeat", { seat: state.seatTypes.find((type) => type.id === way.seatTypeId)?.name ?? "" });
	return (
		<div className="flex flex-wrap items-center gap-2">
			<span className="text-note font-semibold text-ink-3">{t("waysTitle")}</span>
			{alternatives.map((way) => (
				<Button key={labelOf(way)} onClick={() => apply(way)}>
					{labelOf(way)}
				</Button>
			))}
		</div>
	);
}

const OFFLINE_TONE = { confirm: "ok", tentative: "neutral", callback: "warn" } as const;
const OFFLINE_TITLE = {
	confirm: "offlineConfirm",
	tentative: "offlineTentative",
	callback: "offlineCallback",
} as const;
const OFFLINE_BODY = {
	confirm: "offlineConfirmBody",
	tentative: "offlineTentativeBody",
	callback: "offlineCallbackBody",
} as const;

/** 刻みに合わない長さ（延ばした予約の 135 分など）も、選び直さないうちに別の長さへ化けさせない */
function staysOf(step: number, current: number | null): number[] {
	const unit = Math.max(step, 15);
	const list = Array.from({ length: Math.floor((LONGEST_STAY - 30) / unit) + 1 }, (_, index) => 30 + index * unit);
	return current === null || list.includes(current) ? list : [...list, current].sort((a, b) => a - b);
}
