import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { Phone } from "lucide-react";
import { useMemo, useState } from "react";
import { defineMessages, useLocale, useT } from "../../lib/i18n";
import { formatPhone } from "../../lib/phone";
import { useStore } from "../../lib/store";
import { formatDateShort, formatMinute, formatTime } from "../../lib/time";
import { useLedger, useLedgerDay, useReturnedChanges, useToday, type ReturnedChange } from "../../offline";
import { Button, Dialog } from "../../ui";
import { placementOf } from "./booking/placement";
import { useDaySlots } from "./booking/useDaySlots";
import { draftOf } from "./booking/draft";
import { ledgerMessages } from "./messages";
import { TablePicker } from "./TablePicker";
import { tableNames } from "./tableSet";
import { useGuestLabel } from "./useGuestLabel";
import { useLedgerActions } from "./useLedgerActions";

const messages = defineMessages(
	{
		movedStrip: "接続の回復後に、卓が {n}件 変更されました",
		needStrip: "配席できなかった予約が {n}件 あります",
		look: "確認する",
		title: "接続の回復後に変更された予約",
		lead: "オフラインの間に登録した予約をほかの予約と照合し、必要な変更を行いました。",
		moved: "{from} → {to}",
		movedBecause: "先に登録された予約があったため",
		notMovedBecause: "席の移動を伴う登録が、確認した内容のとおりに受け付けられなかったため",
		unassigned: "未配席です",
		wayTime: "{time} に空席があります",
		wayTable: "卓を選択する",
		call: "電話する {phone}",
		ok: "確認しました",
		allOk: "すべて確認しました",
		retimed: "{name}を {time} に変更しました",
	},
	{ look: "Review", ok: "OK" },
);

/** 切れていた間に入れた操作が、つながったあとに変わった所。席が取れなかった予約は、次の一手まで出す */
export function ReturnedChanges() {
	const t = useT(messages);
	const changes = useReturnedChanges();
	const ledger = useLedger();
	const [isOpen, setIsOpen] = useState(false);
	if (changes.length === 0) return null;
	const need = changes.filter((change) => change.kind === "unassigned").length;
	const close = () => setIsOpen(false);
	return (
		<>
			<div
				role="status"
				data-testid="returned-strip"
				className="no-print flex min-h-12 items-center gap-3 border-b border-warn-line bg-warn-tint px-4 text-warn">
				<p className="min-w-0 flex-1 font-bold">
					{need > 0 ? t("needStrip", { n: need }) : t("movedStrip", { n: changes.length })}
				</p>
				<Button onClick={() => setIsOpen(true)}>{t("look")}</Button>
			</div>
			<Dialog
				isOpen={isOpen}
				onClose={close}
				title={t("title")}
				footer={
					<Button
						variant="primary"
						onClick={() => {
							for (const change of changes) ledger.dismissReturned(change);
							close();
						}}>
						{t("allOk")}
					</Button>
				}>
				<p className="text-note text-ink-3">{t("lead")}</p>
				<ul className="divide-y divide-line">
					{changes.map((change) => (
						<ReturnedRow key={`${change.mutationId}:${change.reservationId}`} change={change} />
					))}
				</ul>
			</Dialog>
		</>
	);
}

function ReturnedRow({ change }: { change: ReturnedChange }) {
	const { state } = useLedgerDay(change.serviceDate);
	const row = state?.reservations[change.reservationId];
	if (!state || !row) return null;
	return <ReturnedItem state={state} row={row} change={change} />;
}

function ReturnedItem({ state, row, change }: { state: LedgerState; row: Reservation; change: ReturnedChange }) {
	const t = useT(messages);
	const shared = useT(ledgerMessages);
	const locale = useLocale();
	const today = useToday();
	const ledger = useLedger();
	const { can } = useStore();
	const { run } = useLedgerActions(change.serviceDate);
	const name = useGuestLabel()(row);
	const [isPicking, setIsPicking] = useState(false);
	const isLost = change.kind === "unassigned" && row.isUnassigned;
	const [nowMs] = useState(() => ledger.nowMs());
	const draft = useMemo(
		() => (isLost ? { ...draftOf(state, row, ""), durationMinutes: null } : null),
		[isLost, state, row],
	);
	const ready = useDaySlots(state, draft, nowMs, { exceptId: row.id });
	const nearby = useMemo(() => {
		if (!isLost || !ready) return [];
		return placementOf(ready.state, ready.draft, ready.nowMs, { exceptId: row.id })
			.alternatives.flatMap((way) => (way.kind === "time" ? [way.minute] : []))
			.slice(0, 2);
	}, [isLost, ready, row.id]);
	const done = () => ledger.dismissReturned(change);
	const names = (ids: readonly string[]) => tableNames(state, ids) || shared("unassigned");
	const time = formatTime(row.startMs, state.timeZone, state.settings.dayEndHour);
	const phone = can("guest:read_contact") ? row.guestPhoneE164 : null;
	return (
		<li className="flex flex-col gap-2 py-3">
			<p className="font-bold">
				{change.serviceDate !== today && `${formatDateShort(change.serviceDate, locale)} `}
				{time} {name} {shared("party", { n: row.partySize })}
			</p>
			{isLost ? (
				<p className="text-danger">{t("unassigned")}</p>
			) : (
				<p className="text-ink-2">
					{t("moved", { from: names(change.from), to: names(change.to) })}
					<span className="ml-2 text-note text-ink-3">
						{t(change.kind === "not_moved" ? "notMovedBecause" : "movedBecause")}
					</span>
				</p>
			)}
			<div className="flex flex-wrap gap-2">
				{isLost ? (
					<>
						{nearby.map((minute) => {
							const startMs = row.startMs + (minute - draftOf(state, row, "").minute) * 60_000;
							return (
								<Button
									key={minute}
									onClick={async () => {
										const isDone = await run(
											{
												type: "reservation.update",
												id: row.id,
												changes: { startMs },
												base: { lockNo: row.lockNo, values: { startMs: row.startMs } },
											},
											{ done: t("retimed", { name, time: formatMinute(minute) }) },
										);
										if (isDone) done();
									}}>
									{t("wayTime", { time: formatMinute(minute) })}
								</Button>
							);
						})}
						<Button onClick={() => setIsPicking(true)}>{t("wayTable")}</Button>
						{phone && (
							<a
								href={`tel:${phone}`}
								className="inline-flex min-h-tap items-center gap-2 px-2 font-medium text-link hover-fine:underline hover-fine:underline-offset-4">
								<Phone aria-hidden className="size-4" />
								{t("call", { phone: formatPhone(phone) })}
							</a>
						)}
					</>
				) : (
					<Button onClick={done}>{t("ok")}</Button>
				)}
			</div>
			<TablePicker
				state={state}
				reservation={row}
				isOpen={isPicking}
				onClose={() => setIsPicking(false)}
				onPick={async (command, tableIds) => {
					setIsPicking(false);
					if (await run(command, { done: shared("moved", { name, to: tableNames(state, tableIds) }) })) done();
				}}
			/>
		</li>
	);
}
