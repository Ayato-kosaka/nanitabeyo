import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { reservationsOfDay } from "@shared/domain/ledger/select";
import type { LedgerState } from "@shared/domain/ledger/types";
import { isOccupying } from "@shared/domain/reservationStatus";
import { useMemo, useState } from "react";
import { useLocale, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatDate } from "../../../lib/time";
import { useSyncStatus } from "../../../offline";
import { Button, ConfirmDialog, EmptyState, LinkButton, Notice, RadioList, Section, TextLink } from "../../../ui";
import { beforeOpenText } from "../../store-setup/reception/before";
import { receptionMessages } from "../../store-setup/reception/messages";
import { useLedgerActions } from "../useLedgerActions";
import { useIsPhone } from "../../../lib/useMediaQuery";
import { useMoment } from "../useMoment";
import { ChangeList } from "./ChangeList";
import { changesOfDay, splitsOf, unchangedCount } from "./changes";
import { LooseList, looseOf } from "./LooseList";
import { seatingMessages } from "./messages";
import { SplitDiff } from "./SplitDiff";

/** 配席の画面の主ボタン。日の状態で «確定する / 一括で確認済みにする / 確定を解除する» が入れ替わる */
export function SeatingAction({ state }: { state: LedgerState }) {
	const t = useT(seatingMessages);
	const locale = useLocale();
	const { canPress } = useStore();
	const { connection } = useSyncStatus();
	const { run } = useLedgerActions(state.serviceDate);
	const [isAsking, setIsAsking] = useState(false);
	const [isBusy, setIsBusy] = useState(false);
	const day = state.day?.state ?? "open";
	const loose = looseOf(state).length;
	const changed = changesOfDay(state).length;
	const date = formatDate(state.serviceDate, locale);
	const send = async (command: LedgerCommand, done: string) => {
		setIsBusy(true);
		await run(command, { done });
		setIsBusy(false);
	};
	if (day === "closed" || !canPress("seating:freeze")) return null;
	// 確定は店舗のすべての端末に反映する。通信が切れている端末の古い配席では確定させない
	const disabledReason = connection === "online" ? undefined : t("offline");
	if (day === "frozen") {
		return changed > 0 ? (
			<Button
				variant="primary"
				isBusy={isBusy}
				disabledReason={disabledReason}
				onClick={() => void send({ type: "day.review" }, t("reviewDone", { n: changed }))}>
				{t("review", { n: changed })}
			</Button>
		) : (
			<Button
				isBusy={isBusy}
				disabledReason={disabledReason}
				onClick={() => void send({ type: "day.unfreeze" }, t("unfreezeDone"))}>
				{t("unfreeze")}
			</Button>
		);
	}
	return (
		<>
			<Button
				variant="primary"
				isBusy={isBusy}
				disabledReason={disabledReason}
				onClick={() => (loose > 0 ? setIsAsking(true) : void send({ type: "day.freeze" }, t("freezeDone", { date })))}>
				{t("freeze")}
			</Button>
			<ConfirmDialog
				isOpen={isAsking}
				onClose={() => setIsAsking(false)}
				onConfirm={() => {
					setIsAsking(false);
					void send({ type: "day.freeze", override: t("looseConfirm") }, t("freezeDone", { date }));
				}}
				title={t("looseTitle", { n: loose })}
				body={t("looseBody")}
				confirmLabel={t("looseConfirm")}
				isDanger={false}
			/>
		</>
	);
}

/** 1 行の現在地（確定したか・何件見ればよいか） */
export function useSeatingLead(state: LedgerState): string {
	const t = useT(seatingMessages);
	const moment = useMoment(state);
	const changes = changesOfDay(state);
	const loose = looseOf(state).length;
	const same = unchangedCount(state, changes);
	const status = {
		open: t("stateOpen"),
		awaiting_confirm: t("stateWaiting"),
		frozen: t("stateFrozen", { time: state.day?.frozenMs ? moment(state.day.frozenMs) : "" }),
		closed: t("stateClosed"),
	}[state.day?.state ?? "open"];
	const summary = state.day?.reviewedSnapshot
		? t("summary", { loose, changed: changes.length, same })
		: t("summaryFirst", { loose, same });
	return `${status}・${summary}`;
}

export function SeatingBoard({ state, nowMs }: { state: LedgerState; nowMs: number }) {
	const t = useT(seatingMessages);
	const locale = useLocale();
	const { store, can } = useStore();
	const isPhone = useIsPhone();
	const { connection } = useSyncStatus();
	const { run } = useLedgerActions(state.serviceDate);
	const moment = useMoment(state);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const changes = useMemo(() => changesOfDay(state), [state]);
	const splits = useMemo(() => splitsOf(state, changes), [state, changes]);
	const reviewedMs = state.day?.reviewedMs ?? null;
	const reception = useT(receptionMessages);
	const when = beforeOpenText(state.settings.freezeMinutesBeforeOpen, reception);
	const isEmpty = !reservationsOfDay(state).some((row) => isOccupying(row.status)) && changes.length === 0;
	const canFreeze = can("seating:freeze");
	const timeline = <TextLink to={`/app/${store.id}/ledger?date=${state.serviceDate}`}>{t("timeline")}</TextLink>;
	const isFrozen = state.day?.state === "frozen";
	return (
		<>
			{isEmpty ? (
				<EmptyState title={t("empty", { date: formatDate(state.serviceDate, locale) })} body={t("emptyBody")} />
			) : (
				<>
					<LooseList state={state} nowMs={nowMs} />
					{isFrozen && (
						// 配席が決まってから印刷する。決まる前の紙は、卓の欄が古くなる
						<div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-l border border-line bg-surface px-[18px] py-3 max-md:px-4">
							<p className="min-w-0 flex-1 basis-60">{t("printLead")}</p>
							<LinkButton to={`/app/${store.id}/print?date=${state.serviceDate}&for=hall`}>{t("printOpen")}</LinkButton>
						</div>
					)}
					<Section
						title={t("changes")}
						description={reviewedMs === null ? undefined : t("changesLead", { time: moment(reviewedMs) })}
						aside={!isPhone && timeline}>
						{reviewedMs === null ? (
							<p className="text-ink-2">{t("notReviewed")}</p>
						) : changes.length === 0 ? (
							<Notice tone="ok">{t("changesNone")}</Notice>
						) : (
							<div className="flex flex-col gap-5">
								<ChangeList state={state} changes={changes} selectedId={selectedId} onSelect={setSelectedId} />
								{!isPhone &&
									splits.map((split) => (
										<div key={split.id} className="flex flex-col gap-2">
											{splits.length > 1 && <h3 className="text-note font-bold">{split.name}</h3>}
											<SplitDiff
												state={state}
												split={split}
												reviewedMs={reviewedMs}
												selectedId={selectedId}
												onSelect={(id) => setSelectedId(id === selectedId ? null : id)}
											/>
										</div>
									))}
							</div>
						)}
						{isPhone && timeline}
					</Section>
				</>
			)}
			{canFreeze && (
				<Section
					id="mode"
					title={t("mode")}
					description={t("modeNote")}
					aside={
						can("booking_settings:write") && (
							<LinkButton variant="quiet" to={`/app/${store.id}/settings/reception#freeze`}>
								{t("modeWhen")}
							</LinkButton>
						)
					}>
					<RadioList
						label={t("mode")}
						value={state.settings.freezeMode}
						options={[
							{
								value: "manual_confirm",
								label: t("modeManual"),
								description: t("modeManualBody", { when }),
								disabledReason: connection === "online" ? undefined : t("offline"),
							},
							{
								value: "auto",
								label: t("modeAuto"),
								description: t("modeAutoBody", { when }),
								disabledReason: connection === "online" ? undefined : t("offline"),
							},
						]}
						onChange={(mode) => void run({ type: "day.freeze_mode", mode }, { done: t("modeDone") })}
					/>
				</Section>
			)}
		</>
	);
}
