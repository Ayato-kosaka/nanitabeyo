import { periodsFor } from "@shared/domain/availability";
import { minuteOf } from "@shared/domain/ledger/select";
import type { LedgerState } from "@shared/domain/ledger/types";
import { useState } from "react";
import { isApiError } from "../../../lib/api";
import { useT, type Translate } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatMinute } from "../../../lib/time";
import { MAX_STOPS, mergeWindows, useLedger, useSyncStatus, useWebStops, type StopWindow } from "../../../offline";
import { Button, Field, List, Section, Select, Sheet, showToast, TimeField } from "../../../ui";
import { seatTypesInUse } from "./grid";
import { availabilityMessages } from "./messages";

const ALL = "all";
type Stop = StopWindow & { seatTypeId: string | null };

const stopsOf = (state: LedgerState): Stop[] =>
	state.overrides
		.filter((one) => one.kind === "web_stop")
		.map(({ startMinute, endMinute, seatTypeId }) => ({ startMinute, endMinute, seatTypeId: seatTypeId ?? null }))
		.sort((a, b) => (a.startMinute ?? -1) - (b.startMinute ?? -1));

const useStopText = (state: LedgerState, t: Translate<keyof (typeof availabilityMessages)["ja"]>) => (stop: Stop) => {
	const seat = state.seatTypes.find((type) => type.id === stop.seatTypeId)?.name ?? t("allSeats");
	const time =
		stop.startMinute === null || stop.endMinute === null
			? t("wholeDay")
			: t("range", { from: formatMinute(stop.startMinute), to: formatMinute(stop.endMinute) });
	return `${seat} ${time}`;
};

/** その日だけ、時間帯と席種を限定してネット受付を停止する */
export function WebStops({ state, nowMs }: { state: LedgerState; nowMs: number }) {
	const t = useT(availabilityMessages);
	const { canPress } = useStore();
	const { connection } = useSyncStatus();
	const port = useWebStops();
	const ledger = useLedger();
	const text = useStopText(state, t);
	const [isAdding, setIsAdding] = useState(false);
	const [isBusy, setIsBusy] = useState(false);
	const stops = stopsOf(state);
	const canWrite = canPress("store_profile:write");
	const disabledReason = connection === "online" ? null : t("needsOnline");
	const others = (seatTypeId: string | null) => stops.filter((stop) => stop.seatTypeId === seatTypeId);
	const save = async (seatTypeId: string | null, windows: readonly StopWindow[], done: string): Promise<boolean> => {
		setIsBusy(true);
		try {
			await port.save(state.serviceDate, seatTypeId, windows);
			await ledger.requestSync();
			showToast({ message: done });
			return true;
		} catch (error) {
			// 店長の確認の窓を本人が閉じたときは、何も言わない
			if (!isApiError(error) || error.kind !== "aborted") {
				const isForbidden = isApiError(error) && error.kind === "forbidden";
				showToast({ message: t(isForbidden ? "forbidden" : "failed"), tone: "failed" });
			}
			return false;
		} finally {
			setIsBusy(false);
		}
	};
	const release = (stop: Stop) =>
		save(
			stop.seatTypeId,
			others(stop.seatTypeId).filter((one) => one !== stop),
			t("released", { what: text(stop) }),
		);
	return (
		<Section
			title={t("stops")}
			description={canWrite ? t("stopsNote") : t("managerOnly")}
			aside={
				canWrite && (
					<Button disabledReason={disabledReason} onClick={() => setIsAdding(true)}>
						{t("addStop")}
					</Button>
				)
			}>
			{stops.length === 0 ? (
				<p className="text-ink-3">{t("stopsNone")}</p>
			) : (
				<List label={t("stops")}>
					{stops.map((stop) => (
						<li
							key={`${stop.seatTypeId}-${stop.startMinute}`}
							data-testid="web-stop"
							className="flex min-h-14 items-center gap-3 px-1 py-1.5">
							<span className="min-w-0 flex-1 font-semibold">{text(stop)}</span>
							{canWrite && (
								<Button
									isBusy={isBusy}
									hideReason
									disabledReason={disabledReason}
									aria-label={t("releaseLabel", { what: text(stop) })}
									onClick={() => void release(stop)}>
									{t("release")}
								</Button>
							)}
						</li>
					))}
				</List>
			)}
			{isAdding && (
				<StopForm
					state={state}
					nowMinute={minuteOf(state, nowMs)}
					isBusy={isBusy}
					onClose={() => setIsAdding(false)}
					onSubmit={async (stop) => {
						const windows = mergeWindows([...others(stop.seatTypeId), stop]);
						if (windows.length > MAX_STOPS) {
							showToast({ message: t("tooMany", { n: MAX_STOPS }), tone: "failed" });
							return;
						}
						if (await save(stop.seatTypeId, windows, t("stopped", { what: text(stop) }))) setIsAdding(false);
					}}
				/>
			)}
		</Section>
	);
}

function StopForm({
	state,
	nowMinute,
	isBusy,
	onClose,
	onSubmit,
}: {
	state: LedgerState;
	/** 選択中の日の 0 時から数えた、現在の分。ほかの日なら範囲の外の値になる */
	nowMinute: number;
	isBusy: boolean;
	onClose: () => void;
	onSubmit: (stop: Stop) => Promise<void>;
}) {
	const t = useT(availabilityMessages);
	const periods = periodsFor(state.periods, state.serviceDate, state.overrides, {
		isHoliday: state.isHoliday,
		rule: state.settings.holidayRule,
	});
	const all = periods.length > 0 ? periods : state.periods;
	const first = Math.min(...all.map((period) => period.startMinute), 24 * 60);
	const last = Math.max(...all.map((period) => period.endMinute), first);
	const step = state.settings.slotMinutes;
	const starts = [...all].sort((a, b) => a.startMinute - b.startMinute);
	// 営業中は «今から»、それ以外は最後の時間帯（混雑しやすい夜）を最初の値にする
	const main = starts.find((one) => one.startMinute <= nowMinute && nowMinute < one.endMinute) ?? starts.at(-1);
	const now = Math.ceil(nowMinute / step) * step;
	const [seat, setSeat] = useState(ALL);
	const [from, setFrom] = useState(
		main ? (now > main.startMinute && now < main.endMinute ? now : main.startMinute) : first,
	);
	const [to, setTo] = useState(main?.endMinute ?? last);
	const types = seatTypesInUse(state);
	const isInvalid = to <= from;
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("stopTitle")}
			description={t("stopNote")}
			footer={
				<Button
					variant="primary"
					size="l"
					isFullWidth
					isBusy={isBusy}
					disabledReason={isInvalid ? t("invalidRange") : null}
					onClick={() => void onSubmit({ seatTypeId: seat === ALL ? null : seat, startMinute: from, endMinute: to })}>
					{t("stopSubmit")}
				</Button>
			}>
			<div className="flex flex-col gap-5">
				{types.length > 0 && (
					<Field label={t("seat")}>
						<Select
							value={seat}
							onChange={setSeat}
							options={[
								{ value: ALL, label: t("allSeats") },
								...types.map((type) => ({ value: type.id, label: type.name })),
							]}
						/>
					</Field>
				)}
				<div className="grid grid-cols-2 gap-4">
					<Field label={t("from")}>
						<TimeField value={from} from={first} to={last - step} step={step} onChange={setFrom} />
					</Field>
					<Field label={t("to")}>
						<TimeField value={to} from={first + step} to={last} step={step} onChange={setTo} />
					</Field>
				</div>
			</div>
		</Sheet>
	);
}
