import type { HomeChange } from "@shared/contracts/home";
import { tableIdsOf } from "@shared/domain/ledger/select";
import type { LedgerState } from "@shared/domain/ledger/types";
import { addDays, toServiceTime } from "@shared/domain/serviceDate";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDateShort, formatMonthDay, formatTime, joinDateTime } from "../../lib/time";
import {
	Activity,
	ActivityLegend,
	EmptyState,
	ErrorState,
	Panel,
	SkeletonRows,
	TextLink,
	type ActivityTone,
} from "../../ui";
import { sourceMessages, tableNames, useGuestLabel } from "../ledger";
import { linesOf } from "../ledger/detail/history";
import { detailMessages } from "../ledger/detail/messages";
import { changeMessages, homeMessages } from "./messages";

type Sentence = keyof (typeof changeMessages)["ja"];
const BY_GUEST = new Set<HomeChange["actor"]["kind"]>(["guest", "guest_ai", "voice_ai", "media"]);
/** 元に戻した操作。戻す前の操作は、API が履歴から除く */
const REVERTS = new Set<HomeChange["kind"]>(["undone", "undo_seat", "undo_no_show"]);
const TONE: Partial<Record<HomeChange["kind"], ActivityTone>> = {
	created: "ok",
	submitted: "ok",
	confirmed: "ok",
	restored: "ok",
	changed: "info",
	table_unassigned: "info",
	declined: "alert",
	cancelled: "alert",
	no_show: "alert",
};

const sentenceOf = ({ kind, actor }: HomeChange): Sentence =>
	REVERTS.has(kind)
		? "undone"
		: kind === "created" && BY_GUEST.has(actor.kind)
			? "createdByGuest"
			: kind === "cancelled" && BY_GUEST.has(actor.kind)
				? "cancelledByGuest"
				: kind in changeMessages.ja
					? (kind as Sentence)
					: "changed";

/** 予約の変更の履歴。だれの、いつの予約が、どう変わったか */
export function ChangesPanel({
	state,
	nowMs,
	changes: all,
	limit,
	error,
	onRetry,
}: {
	state: LedgerState;
	nowMs: number;
	/** 読み終えるまでは null */
	changes: readonly HomeChange[] | null;
	limit: number;
	error: unknown;
	onRetry: () => void;
}) {
	const t = useT(homeMessages);
	const sentence = useT(changeMessages);
	const detail = useT(detailMessages);
	const source = useT(sourceMessages);
	const locale = useLocale();
	const guestLabel = useGuestLabel();
	const { store } = useStore();
	const { timeZone, settings } = state;
	const changes = all && all.slice(0, limit);

	// 記録した日時は、営業日ではなく暦の日時で書く（25:10 ではなく翌日の 1:10）
	const dayOf = (ms: number) => toServiceTime(new Date(ms), timeZone, 24).serviceDate;
	const today = dayOf(nowMs);
	const at = (ms: number) => {
		const day = dayOf(ms);
		const time = formatTime(ms, timeZone, 24);
		if (day === today) return t("todayAt", { time });
		if (day === addDays(today, -1)) return t("yesterdayAt", { time });
		return joinDateTime(formatMonthDay(day, locale), time);
	};
	/** 配席を解除した記録には、いまの卓を添える。自動で再び配席された記録は、履歴に出さないため */
	const tableOf = ({ id, tables }: HomeChange["reservation"]) => {
		const own = state.reservations[id];
		const names = own ? tableNames(state, tableIdsOf(state, id)) : tables.join("+");
		return names ? t("tableNow", { table: names }) : t("tableNone");
	};
	const noteOf = ({ kind, changes: fields, reservation }: HomeChange) => {
		const lines = kind === "changed" ? linesOf(fields, state, locale) : [];
		if (lines.length > 0) {
			return lines
				.map((line) =>
					line.to === ""
						? detail("cleared", { label: detail(line.label) })
						: line.from === ""
							? detail("set", { label: detail(line.label), to: line.to })
							: detail("fromTo", { label: detail(line.label), from: line.from, to: line.to }),
				)
				.join("・");
		}
		return [
			joinDateTime(
				formatDateShort(reservation.serviceDate, locale),
				formatTime(reservation.startMs, timeZone, settings.dayEndHour),
			),
			t("people", { n: reservation.partySize }),
			reservation.sourceMedia ?? source(reservation.source),
			kind === "table_unassigned" && tableOf(reservation),
		]
			.filter(Boolean)
			.join("・");
	};
	return (
		<Panel
			title={t("changes")}
			description={t("changesLead")}
			aside={<TextLink to={`/app/${store.id}/ledger/list?date=${state.serviceDate}`}>{t("openList")}</TextLink>}
			footer={
				!!changes?.length && (
					<ActivityLegend
						items={[
							{ tone: "ok", label: t("toneOk") },
							{ tone: "info", label: t("toneInfo") },
							{ tone: "alert", label: t("toneAlert") },
							{ tone: "neutral", label: t("toneNeutral") },
						]}
					/>
				)
			}>
			{changes === null ? (
				error ? (
					<ErrorState error={error} onRetry={onRetry} />
				) : (
					<SkeletonRows count={5} />
				)
			) : changes.length === 0 ? (
				<EmptyState title={t("changesNone")} body={t("changesNoneBody")} />
			) : (
				<Activity
					label={t("changes")}
					items={changes.map((change) => ({
						key: change.id,
						at: at(change.occurredMs),
						tone: TONE[change.kind] ?? "neutral",
						to: `/app/${store.id}/reservations/${change.reservation.id}?date=${change.reservation.serviceDate}`,
						subject: guestLabel(change.reservation),
						text: sentence(sentenceOf(change)),
						note: noteOf(change),
						by: BY_GUEST.has(change.actor.kind)
							? (change.reservation.sourceMedia ?? source(change.reservation.source))
							: change.actor.name
								? t("by", { name: change.actor.name })
								: undefined,
					}))}
				/>
			)}
		</Panel>
	);
}
