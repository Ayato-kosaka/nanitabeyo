import type { DeclinedEntries, DeclinedEntry } from "@shared/contracts/booking";
import { toServiceTime } from "@shared/domain/serviceDate";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { apiFetch, storePath } from "../../lib/api";
import { cx } from "../../lib/cx";
import { defineMessages, useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDateShort, formatMinute, formatTime } from "../../lib/time";
import { useDeclined, useToday } from "../../offline";
import { Badge, Button, ConfirmDialog, DateField, ErrorState, List, Sheet, showToast, SkeletonRows } from "../../ui";
import { sourceMessages } from "../ledger/messages";
import { declinedReasonKey } from "./declinedReasons";
import { reservationStatsMessages } from "./messages";

const messages = defineMessages(
	{
		open: "お断りの記録を確認する",
		title: "お断りの記録",
		byDate: "ご希望の来店日ごとに表示します",
		body: "満席、人数の上限、席の確保などを理由とするお断りを、日報の「満席によるお断り」に数えます。席種やコースのご希望に沿えなかった場合は、台帳に空席があっても満席に数えます。",
		none: "この来店日のお断りの記録はありません",
		staff: "店舗で記録したお断り",
		staffNone: "店舗で記録したお断りはありません",
		automatic: "ネット予約などで自動的に記録したお断り",
		more: "新しいものから {n}件を表示しています。",
		party: "{time} {n}名",
		noTime: "時刻の指定なし {n}名",
		recorded: "{source}・{at} に記録",
		recordedByStaff: "{at} に記録",
		recovered: "その後に予約",
		notCounted: "日報の件数の対象外",
		cancel: "取り消す",
		cancelOf: "{who}のお断りの記録を取り消す",
		cancelTitle: "{who}のお断りの記録を取り消しますか",
		cancelBody: "日報と予約の分析の件数から除きます。取り消した記録は元に戻せません。",
		confirm: "記録を取り消す",
		cancelled: "{who}のお断りの記録を取り消しました",
		failed: "お断りの記録を取り消せませんでした。接続を確認し、再度「取り消す」を押してください",
	},
	{
		open: "Review the records",
		title: "Turned-away records",
		none: "No records for this day",
		staff: "Recorded by staff",
		automatic: "Recorded automatically",
		party: "{time}, party of {n}",
		cancel: "Remove",
		confirm: "Remove the record",
	},
);

/**
 * #2303 その日のお断りの記録を 1 件ずつ確認し、誤って記録したものを取り消す。
 * 日報は件数だけなので、記録した直後に気付かなかった誤りは、ここから直す
 */
export function DeclinedRecords({ date, className }: { date: string; className?: string }) {
	const t = useT(messages);
	const { can } = useStore();
	const [isOpen, setIsOpen] = useState(false);
	if (!can("reservation:read")) return null;
	return (
		<>
			<Button variant="quiet" className={cx("no-print", className)} onClick={() => setIsOpen(true)}>
				{t("open")}
			</Button>
			{isOpen && <RecordsSheet date={date} onClose={() => setIsOpen(false)} />}
		</>
	);
}

function RecordsSheet({ date: firstDate, onClose }: { date: string; onClose: () => void }) {
	const t = useT(messages);
	const { store, can, requireOperator } = useStore();
	const port = useDeclined();
	const queries = useQueryClient();
	const today = useToday();
	// 日報は当日までしか開けない。先の日のお断りを誤って記録しても、その日を待たずに取り消せるようにする
	const [date, setDate] = useState(firstDate);
	const { data, error, refetch } = useQuery({
		queryKey: ["analytics", store.id, "declined-records", date],
		queryFn: ({ signal }) =>
			apiFetch<DeclinedEntries>(storePath(store.id, "/declined-requests/records"), { query: { date }, signal }),
		networkMode: "always",
	});
	const [asked, setAsked] = useState<DeclinedEntry | null>(null);
	const [isBusy, setIsBusy] = useState(false);
	const whoOf = ({ minute, partySize }: DeclinedEntry) =>
		minute === null ? t("noTime", { n: partySize }) : t("party", { time: formatMinute(minute), n: partySize });
	const cancel = async (entry: DeclinedEntry) => {
		if (!entry.requestId || !(await requireOperator())) return;
		setIsBusy(true);
		try {
			await port.cancel(entry.requestId);
			showToast({ message: t("cancelled", { who: whoOf(entry) }) });
			// 日報と分析の件数も読み直す
			await queries.invalidateQueries({ queryKey: ["analytics", store.id] });
		} catch {
			showToast({ message: t("failed"), tone: "failed" });
		} finally {
			setIsBusy(false);
			setAsked(null);
		}
	};
	const items = data?.items ?? [];
	const automatic = items.filter((entry) => !entry.requestId);
	const byStaff = items.filter((entry) => entry.requestId);
	const rowOf = (entry: DeclinedEntry) => (
		<Row key={entry.id} entry={entry} who={whoOf(entry)}>
			{entry.requestId && can("reservation:write") && (
				<Button aria-label={t("cancelOf", { who: whoOf(entry) })} onClick={() => setAsked(entry)}>
					{t("cancel")}
				</Button>
			)}
		</Row>
	);
	return (
		<Sheet isOpen onClose={onClose} title={t("title")} description={t("byDate")}>
			<div className="flex flex-col gap-5" data-testid="declined-records">
				<div className="-mt-2 -ml-2.5">
					<DateField value={date} today={today} onChange={setDate} />
				</div>
				<p className="text-note text-ink-2">{t("body")}</p>
				{error && !data ? (
					<ErrorState error={error} onRetry={() => void refetch()} />
				) : !data ? (
					<SkeletonRows count={4} />
				) : items.length === 0 ? (
					<p className="border-y border-line py-3 text-body text-ink-3">{t("none")}</p>
				) : (
					<>
						<section className="flex flex-col gap-2">
							<h3 className="text-body font-bold">{t("staff")}</h3>
							{byStaff.length > 0 ? (
								<List label={t("staff")}>{byStaff.map(rowOf)}</List>
							) : (
								<p className="border-y border-line py-3 text-body text-ink-3">{t("staffNone")}</p>
							)}
						</section>
						{automatic.length > 0 && (
							<section className="flex flex-col gap-2">
								<h3 className="text-body font-bold">{t("automatic")}</h3>
								<List label={t("automatic")}>{automatic.map(rowOf)}</List>
								{data.hasMore && <p className="text-note text-ink-3">{t("more", { n: items.length })}</p>}
							</section>
						)}
					</>
				)}
			</div>
			{asked && (
				<ConfirmDialog
					isOpen
					onClose={() => !isBusy && setAsked(null)}
					onConfirm={() => void cancel(asked)}
					title={t("cancelTitle", { who: whoOf(asked) })}
					body={t("cancelBody")}
					confirmLabel={t("confirm")}
					isBusy={isBusy}
				/>
			)}
		</Sheet>
	);
}

function Row({ entry, who, children }: { entry: DeclinedEntry; who: string; children: ReactNode }) {
	const t = useT(messages);
	const reason = useT(reservationStatsMessages);
	const source = useT(sourceMessages);
	const locale = useLocale();
	const { store } = useStore();
	const { serviceDate } = toServiceTime(new Date(entry.recordedMs), store.timeZone, store.dayEndHour);
	const at = `${formatDateShort(serviceDate, locale)} ${formatTime(entry.recordedMs, store.timeZone, store.dayEndHour)}`;
	return (
		<li className="flex items-center gap-3 py-2.5">
			<div className="min-w-0 flex-1">
				<p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body font-semibold">
					{who}
					{entry.isRecovered && <Badge tone="ok">{t("recovered")}</Badge>}
					{!entry.isFull && <Badge>{t("notCounted")}</Badge>}
				</p>
				<p className="text-note text-ink-2">{reason(declinedReasonKey(entry.reason))}</p>
				<p className="text-note text-ink-3">
					{/* 店舗の記録は受付の経路を聞いていない。以前の記録に残る «電話» も、確かめた値ではないので出さない */}
					{entry.requestId ? t("recordedByStaff", { at }) : t("recorded", { source: source(entry.source), at })}
				</p>
			</div>
			{children}
		</li>
	);
}
