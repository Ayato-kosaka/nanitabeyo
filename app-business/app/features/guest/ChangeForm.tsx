import type { GuestReservation, GuestSlot } from "@shared/contracts/guestBooking";
import { clampParty, USUAL_MINUTE } from "@shared/domain/guestBooking";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, Notice } from "../../ui";
import { guestProblem, tokenPathOf, useBookingPage, useChangeSlots, useGuestApi } from "./api";
import { Alternatives } from "./Alternatives";
import { Block } from "./Block";
import { BottomBar } from "./BottomBar";
import { DayPicker } from "./DayPicker";
import { useGuestFormat, useGuestT } from "./format";
import { GuestPageError, GuestPageSkeleton } from "./GuestStates";
import { manageMessages } from "./manageMessages";
import { PartyPicker } from "./PartyPicker";
import { hasOpenSlot, SlotGridSkeleton, TimePicker } from "./TimePicker";

/** 日時と人数を変える。いまの予約を上に出したまま選び、最後に «変えたあと» を見てから決める */
export function ChangeForm({
	token,
	booking,
	onClose,
	onChanged,
}: {
	token: string;
	booking: GuestReservation;
	onClose: () => void;
	onChanged: () => void;
}) {
	const t = useT(manageMessages);
	const common = useGuestT();
	const format = useGuestFormat();
	const call = useGuestApi();
	const page = useBookingPage(booking.storeKey ?? booking.storeId);

	const now = format.split(booking.startMs, booking.timeZone);
	const [party, setParty] = useState({ partySize: booking.partySize, childCount: booking.childCount });
	const [date, setDate] = useState(now.date);
	const [startMs, setStartMs] = useState<number | null>(booking.startMs);
	const [isBusy, setIsBusy] = useState(false);
	const [problem, setProblem] = useState<unknown>(null);
	const slots = useChangeSlots(token, party.partySize, date, null);
	const isEmpty = slots.data !== undefined && !hasOpenSlot(slots.data.slots);
	const near = useChangeSlots(token, party.partySize, isEmpty ? date : null, now.minute || USUAL_MINUTE);

	if (page.isError) return <GuestPageError error={page.error} onRetry={() => void page.refetch()} notFound="store" />;
	if (!page.data) return <GuestPageSkeleton />;

	const isAvailable = (ms: number | null) =>
		ms !== null && (slots.data?.slots.some((slot) => slot.startMs === ms && slot.isAvailable) ?? false);
	const isSameParty = party.partySize === booking.partySize && party.childCount === booking.childCount;
	// 時刻を変えずに人数だけ変える人のために、いまの時刻は最初から選んである
	const picked = isAvailable(startMs) || (startMs === booking.startMs && isSameParty) ? startMs : null;
	const isSame = picked === booking.startMs && isSameParty;
	const textOf = (ms: number, people: number) =>
		`${format.dateTime(ms, booking.timeZone)}${common("listSeparator")}${format.people(people)}`;

	const pickAlternative = (ms: number) => {
		setDate(format.split(ms, booking.timeZone).date);
		setStartMs(ms);
	};
	const save = async () => {
		if (picked === null) return;
		setIsBusy(true);
		setProblem(null);
		try {
			await call(tokenPathOf(token), {
				method: "PATCH",
				body: {
					...(picked === booking.startMs ? {} : { startMs: picked }),
					...(isSameParty ? {} : party),
				},
			});
			onChanged();
		} catch (error) {
			setProblem(error);
			void slots.refetch();
		} finally {
			setIsBusy(false);
		}
	};
	return (
		<div className="flex flex-col gap-6 pt-6">
			<div className="flex flex-col gap-1">
				<p className="font-semibold text-ink-2">{booking.storeName}</p>
				<h1 className="text-title leading-title font-bold">{t("changeTitle")}</h1>
				<p className="text-note text-ink-3">
					{t("changeNow")} {textOf(booking.startMs, booking.partySize)}
				</p>
			</div>
			<Block title={common("party")}>
				<PartyPicker
					{...party}
					min={Math.min(page.data.minParty, booking.partySize)}
					max={Math.max(clampParty(booking.partySize, page.data), page.data.maxParty)}
					onChange={setParty}
				/>
			</Block>
			<DayPicker
				storeKey={page.data.key}
				party={party}
				firstDate={page.data.firstDate}
				lastDate={page.data.lastDate}
				value={date}
				keepOpen={now.date}
				onChange={setDate}
			/>
			<Block title={common("time")} aside={format.date(date)}>
				{slots.isError ? (
					<Notice tone="danger" action={<Button onClick={() => void slots.refetch()}>{common("retry")}</Button>}>
						<p>{common(guestProblem(slots.error))}</p>
					</Notice>
				) : !slots.data ? (
					<SlotGridSkeleton />
				) : isEmpty ? (
					<div className="flex flex-col gap-5">
						<p className="font-bold">{common("dayNoneTitle", { date: format.date(date) })}</p>
						{near.data?.alternatives && (
							<Alternatives
								// 予約の変更で別の店へは移れない
								alternatives={{ ...near.data.alternatives, stores: [], seatTypes: [] }}
								busyMs={null}
								date={date}
								partySize={party.partySize}
								fromStoreId={booking.storeId}
								onPickTime={pickAlternative}
								onPickDay={(day) => pickAlternative(day.startMs)}
								onPickSeat={() => undefined}
							/>
						)}
					</div>
				) : (
					<TimePicker
						slots={slots.data.slots.map(
							// 短い滞在の案は、変更では選べない（席の時間が黙って縮む）
							(slot): GuestSlot => ({ ...slot, shortStay: null }),
						)}
						chosenMs={picked}
						busyMs={null}
						onPick={(slot) => setStartMs(slot.startMs)}
					/>
				)}
			</Block>
			<BottomBar
				notice={
					problem !== null && (
						<div role="alert">
							<Notice tone="danger">
								<p>{common(guestProblem(problem))}</p>
							</Notice>
						</div>
					)
				}>
				<div className="flex flex-col gap-2">
					<p aria-live="polite" className="text-note text-ink-2">
						{picked === null || isSame ? t("changePick") : `${t("changeTo")} ${textOf(picked, party.partySize)}`}
					</p>
					<div className="flex gap-2">
						<Button size="l" onClick={onClose}>
							{common("back")}
						</Button>
						<Button
							variant="primary"
							size="l"
							isFullWidth
							isBusy={isBusy}
							disabledReason={picked === null || isSame ? t("changePick") : null}
							hideReason
							onClick={() => void save()}>
							{t("changeSubmit")}
						</Button>
					</div>
				</div>
			</BottomBar>
		</div>
	);
}
