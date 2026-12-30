import type { LedgerState } from "@shared/domain/ledger/types";
import { useLocale, useT } from "../../../lib/i18n";
import { formatDate, formatTime } from "../../../lib/time";
import { useLedger } from "../../../offline";
import { Button, Dialog, Facts, Notice } from "../../../ui";
import { uiMessages } from "../../../ui/messages";
import { ledgerMessages } from "../messages";
import { tableNames } from "../tableSet";
import { useGuestLabel } from "../useGuestLabel";
import { bookingMessages } from "./messages";
import { MoveTable } from "./MoveTable";
import { seatsAfter } from "./placement";
import type { NewBooking } from "./useNewBooking";

const CHANGE_TEXT = {
	taken: "movesTaken",
	updated: "movesUpdated",
	open: "movesOpen",
	gone: "movesGone",
	offline: "movesOffline",
	unanswered: "movesUnanswered",
} as const;

/**
 * #2302 席割りの確定後に、ほかの予約の席を移して登録する前の確認。登録する予約と、移す予約・前後の卓・来店時刻を
 * 1 つの画面に示し、押したときだけ登録する。状態が変わっていたら、閉じずに新しい内容で確認し直す。
 */
export function MoveReviewDialog({ state, review }: { state: LedgerState; review: NonNullable<NewBooking["review"]> }) {
	const t = useT(bookingMessages);
	const ui = useT(uiMessages);
	const shared = useT(ledgerMessages);
	const locale = useLocale();
	const guestLabel = useGuestLabel();
	const ledger = useLedger();
	const { command, proposal, change, isBusy, close, confirm } = review;
	const isOpen = change === "open";
	const isUnanswered = change === "unanswered";
	const tableIds = isOpen
		? seatsAfter(ledger.preview(command, state.serviceDate), command.id)
		: (proposal?.tableIds ?? []);
	return (
		<Dialog
			isOpen
			onClose={close}
			title={t("movesTitle")}
			// 送信の結果が分かる前に閉じると、登録できたかを確認できない
			isLocked={isBusy}
			footer={
				isUnanswered ? (
					<Button size="l" className="flex-1" onClick={close}>
						{ui("close")}
					</Button>
				) : (
					<>
						<Button size="l" isBusy={isBusy} onClick={close}>
							{ui("back")}
						</Button>
						{(proposal || isOpen) && (
							<Button size="l" variant="primary" className="flex-1" isBusy={isBusy} onClick={confirm}>
								{t(isBusy ? "registering" : isOpen ? "save" : "saveMoves")}
							</Button>
						)}
					</>
				)
			}>
			{change && (
				<div role="alert">
					<Notice tone={isOpen ? "ok" : "warn"}>{t(CHANGE_TEXT[change])}</Notice>
				</div>
			)}
			<Facts
				items={[
					{
						label: t("movesNew"),
						value: (
							<span className="font-bold">
								{formatDate(state.serviceDate, locale)}{" "}
								{formatTime(command.startMs, state.timeZone, state.settings.dayEndHour)}{" "}
								<span className="whitespace-nowrap">
									{guestLabel({ guestName: command.details?.guestName ?? null })}{" "}
									{shared("party", { n: command.partySize })}
								</span>
							</span>
						),
					},
					...(tableIds.length > 0
						? [{ label: shared("table"), value: <span className="font-bold">{tableNames(state, tableIds)}</span> }]
						: []),
				]}
			/>
			{proposal && !isOpen && (
				<div className="flex flex-col gap-1">
					<h3 className="text-body font-bold">{t("movesList", { n: proposal.moves.length })}</h3>
					<MoveTable state={state} moves={proposal.moves} />
					<p className="pt-1 text-note text-ink-3">{t("movesNote")}</p>
				</div>
			)}
		</Dialog>
	);
}
