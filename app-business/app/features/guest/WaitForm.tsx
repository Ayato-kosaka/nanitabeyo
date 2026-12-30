import type { GuestBookingPage, GuestWait, GuestWaitInput } from "@shared/contracts/guestBooking";
import { useState } from "react";
import { useNavigate } from "react-router";
import { focusFirstInvalid } from "../../lib/focusInvalid";
import { Button, Notice, Select } from "../../ui";
import { guestProblem, storePathOf, useGuestApi, useSlots } from "./api";
import { Block } from "./Block";
import { BottomBar } from "./BottomBar";
import { checkPerson, hasErrors, toPersonBody, type Contact } from "./contact";
import { ContactFields } from "./ContactFields";
import { useGuestFormat, useGuestT } from "./format";

const STEP = 30;
/** 店の時刻がまだ分からないときの幅 */
const FALLBACK = { from: 11 * 60, to: 23 * 60 };

/** 満席の日に «空いたら知らせて» と頼む。聞くのは、来られる時間の幅と連絡先だけ */
export function WaitForm({
	page,
	date,
	party,
	seatTypeId,
	courseId,
	around,
	contact,
	onContact,
}: {
	page: GuestBookingPage;
	date: string;
	party: { partySize: number; childCount: number };
	seatTypeId: string | null;
	courseId: string | null;
	/** 入りたかった時刻。前後 1 時間を最初の値にする */
	around: number;
	contact: Contact;
	onContact: (contact: Contact) => void;
}) {
	const t = useGuestT();
	const format = useGuestFormat();
	const call = useGuestApi();
	const navigate = useNavigate();
	const { data } = useSlots(page.key, { ...party, seatTypeId, courseId }, date, null);
	const minutes = (data?.slots ?? []).map((slot) => slot.minute);
	const first = minutes.length > 0 ? Math.min(...minutes) : FALLBACK.from;
	const last = minutes.length > 0 ? Math.max(...minutes) : FALLBACK.to;
	const options: number[] = [];
	for (let minute = first; minute < last; minute += STEP) options.push(minute);
	options.push(last);
	const near = (minute: number) =>
		options.reduce((best, item) => (Math.abs(item - minute) < Math.abs(best - minute) ? item : best), options[0]!);

	const [range, setRange] = useState<{ from: number; to: number } | null>(null);
	const from = near(range?.from ?? around - 60);
	const to = near(range?.to ?? around + 60);
	const [id] = useState(() => crypto.randomUUID());
	const [isChecked, setIsChecked] = useState(false);
	const [isBusy, setIsBusy] = useState(false);
	const [problem, setProblem] = useState<unknown>(null);
	const errors = isChecked ? checkPerson(contact) : {};
	const isRangeWrong = from > to;

	const submit = async () => {
		setIsChecked(true);
		if (hasErrors(checkPerson(contact)) || isRangeWrong) {
			focusFirstInvalid("form");
			return;
		}
		setIsBusy(true);
		setProblem(null);
		try {
			const body: GuestWaitInput = {
				id,
				date,
				fromMinute: from,
				toMinute: to,
				partySize: party.partySize,
				seatTypeId,
				courseId,
				...toPersonBody(contact, format.locale),
			};
			const wait = await call<GuestWait>(storePathOf(page.key, "/waitlist"), { method: "POST", body });
			void navigate(`/m/${wait.token}`, { replace: true, state: { isNew: true } });
		} catch (error) {
			setProblem(error);
		} finally {
			setIsBusy(false);
		}
	};
	const choices = options.map((minute) => ({ value: String(minute), label: format.clock(minute) }));
	return (
		<form
			noValidate
			className="flex flex-col gap-8"
			onSubmit={(event) => {
				event.preventDefault();
				if (!isBusy) void submit();
			}}>
			<p>{t("waitLead", { date: format.date(date), n: party.partySize })}</p>
			<Block title={t("waitRangeTitle")}>
				<div tabIndex={-1} data-invalid={isRangeWrong} className="flex items-center gap-2 outline-none">
					<Select
						aria-label={t("waitEarliest")}
						options={choices}
						value={String(from)}
						onChange={(value) => setRange({ from: Number(value), to })}
						className="w-36"
					/>
					<span aria-hidden>–</span>
					<Select
						aria-label={t("waitLatest")}
						options={choices}
						value={String(to)}
						onChange={(value) => setRange({ from, to: Number(value) })}
						className="w-36"
					/>
				</div>
				{isRangeWrong && (
					<p role="alert" className="text-note font-semibold text-danger">
						{t("waitRangeWrong")}
					</p>
				)}
			</Block>
			<div className="flex flex-col gap-5">
				<ContactFields
					contact={contact}
					errors={errors}
					isWaiting
					onChange={(patch) => onContact({ ...contact, ...patch })}
				/>
			</div>
			<BottomBar
				notice={
					problem !== null && (
						<div role="alert">
							<Notice tone="danger">
								<p>{t(guestProblem(problem))}</p>
							</Notice>
						</div>
					)
				}>
				<Button type="submit" variant="primary" size="l" isFullWidth isBusy={isBusy}>
					{t("waitSubmit")}
				</Button>
			</BottomBar>
		</form>
	);
}
