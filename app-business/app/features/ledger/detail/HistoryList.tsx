import type { LedgerActor, LedgerState } from "@shared/domain/ledger/types";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useLocale, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatMoment } from "../../../lib/time";
import { useIsSending, useLedger, useLedgerReads, useToday } from "../../../offline";
import { Button, ErrorState, Notice, Section, SkeletonRows } from "../../../ui";
import { isApiError } from "../../../lib/api";
import { useLedgerActions } from "../useLedgerActions";
import { canUndo, entriesOf, type HistoryEntry } from "./history";
import { detailMessages, eventMessages } from "./messages";

const ACTOR = {
	guest: "byGuest",
	store_ai: "byAi",
	guest_ai: "byAi",
	voice_ai: "byAi",
	media: "byMedia",
	pos: "byPos",
	auto_assign: "byAuto",
	operator: "byOperator",
	system: "bySystem",
	member: "someone",
	staff: "someone",
} as const satisfies Record<LedgerActor["kind"], string>;

/** これより遅れて届いた操作は «切れている間に押した» と書く。並びが時刻と食い違って見えるため */
const LATE_MS = 60_000;

/** 誰が・いつ・何を・なぜ変えたか。1 回の操作ごとに 1 行で、その操作だけを戻せる */
export function HistoryList({
	state,
	reservationId,
	/** 予約が変わったら読み直す */
	lockNo,
}: {
	state: LedgerState;
	reservationId: string;
	lockNo: number;
}) {
	const t = useT(detailMessages);
	const locale = useLocale();
	const reads = useLedgerReads();
	const { store, can } = useStore();
	// 版は押した瞬間に進む。届いてからもう一度読まないと、いま押した分が記録に出ないままになる
	const isSending = useIsSending(reservationId);
	const query = useInfiniteQuery({
		queryKey: ["ledger", store.id, "history", reservationId, lockNo, isSending],
		queryFn: ({ pageParam, signal }) => reads.history(reservationId, pageParam, signal),
		initialPageParam: null as string | null,
		getNextPageParam: (page) => page.nextCursor,
		placeholderData: (previous) => previous,
		retry: false,
	});
	const entries = useMemo(
		() => entriesOf(query.data?.pages.flatMap((page) => page.items) ?? [], state, locale),
		[query.data, state, locale],
	);
	const isOffline = isApiError(query.error) && query.error.kind === "offline";
	return (
		<Section title={t("history")}>
			{query.isPending ? (
				<SkeletonRows count={3} />
			) : query.error && entries.length === 0 ? (
				isOffline ? (
					<Notice>{t("historyPartial")}</Notice>
				) : (
					<ErrorState error={query.error} onRetry={() => void query.refetch()} />
				)
			) : entries.length === 0 ? (
				<p className="text-ink-3">{t("historyEmpty")}</p>
			) : (
				<ol data-testid="history" className="divide-y divide-line border-y border-line">
					{entries.map((entry) => (
						<Entry key={entry.batchId} state={state} entry={entry} canWrite={can("reservation:write")} />
					))}
				</ol>
			)}
			{query.hasNextPage && (
				<Button isBusy={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
					{t("historyMore")}
				</Button>
			)}
		</Section>
	);
}

function Entry({ state, entry, canWrite }: { state: LedgerState; entry: HistoryEntry; canWrite: boolean }) {
	const t = useT(detailMessages);
	const kind = useT(eventMessages);
	const locale = useLocale();
	const today = useToday();
	const ledger = useLedger();
	const { undo } = useLedgerActions(state.serviceDate);
	// 自動処理の名前は、社内の処理の識別子。画面には出さない
	const who = (entry.actor.kind === "system" ? null : entry.actor.name) ?? t(ACTOR[entry.actor.kind]);
	// 卓が無かった予約に入れただけなら «席を空けるため» ではない
	const isPushed =
		entry.actor.kind === "auto_assign" && entry.lines.some((line) => line.label === "fieldTables" && line.from !== "");
	return (
		<li className="flex items-start gap-3 py-3">
			<div className="min-w-0 flex-1">
				<p className="font-semibold">{[...new Set(entry.events.map((event) => kind(event.kind)))].join("・")}</p>
				{entry.lines.map((line) => (
					<p key={line.label} className="text-note text-ink-2 [overflow-wrap:anywhere]">
						{line.to === ""
							? t("cleared", { label: t(line.label) })
							: line.from === ""
								? t("set", { label: t(line.label), to: line.to })
								: t("fromTo", { label: t(line.label), from: line.from, to: line.to })}
					</p>
				))}
				<p className="text-note text-ink-3">
					{[
						formatMoment(
							entry.occurredMs,
							today,
							{ timeZone: state.timeZone, dayEndHour: state.settings.dayEndHour },
							locale,
						),
						entry.deviceName ? t("byDevice", { who, device: entry.deviceName }) : who,
						isPushed && t("becauseAuto"),
						entry.recordedMs - entry.occurredMs > LATE_MS && t("late"),
					]
						.filter(Boolean)
						.join("・")}
				</p>
			</div>
			{canWrite && canUndo(entry) && (
				<Button
					onClick={() => {
						// この端末で押した操作でなくても戻せるように、記録を台帳へ先に渡す
						ledger.rememberBatch(entry.batchId, entry.events);
						void undo(entry.batchId);
					}}>
					{t("undoBatch")}
				</Button>
			)}
		</li>
	);
}
