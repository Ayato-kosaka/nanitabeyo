import type { GuestBookingPage, GuestCreateResult, GuestSlot } from "@shared/contracts/guestBooking";
import { bookingSteps, clampParty, readBookingLink, USUAL_MINUTE, type BookingStep } from "@shared/domain/guestBooking";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { isApiError } from "../../lib/api";
import { Button, Notice } from "../../ui";
import { CouponPicker, useStoreCoupons } from "../coupons/GuestCoupons";
import { Alternatives } from "./Alternatives";
import { guestProblem, isReason, tokenPathOf, useCalendar, useGuestApi, useSlots } from "./api";
import { Block } from "./Block";
import { ContactStep, emptyContact, toContactBody, type Contact } from "./ContactStep";
import { CourseStep } from "./CourseStep";
import { DayPicker } from "./DayPicker";
import { useGuestFormat, useGuestT } from "./format";
import { CallLink } from "./GuestStates";
import { HoldBar, useNow } from "./HoldBar";
import { PartyPicker } from "./PartyPicker";
import { hasOpenSlot, SlotGridSkeleton, TimePicker } from "./TimePicker";
import { useHold, type HeldSeat, type HoldChoice } from "./useHold";
import { WaitForm } from "./WaitForm";

type Screen = BookingStep | "wait";
const isCouponRefused = (error: unknown) => isApiError(error) && error.code === "COUPON_NOT_USABLE";
const SCREENS: readonly string[] = ["time", "course", "contact", "wait"] satisfies Screen[];

/**
 * 予約の流れ。3 画面まで（日時 → コースと席 → 連絡先）。選ぶもののない店では 2 画面で終わる。
 * 画面の移り変わりは履歴に積む。ブラウザの «戻る» で 1 つ前の画面に戻れ、入れた内容は消えない。
 */
export function BookingFlow({ page }: { page: GuestBookingPage }) {
	const t = useGuestT();
	const format = useGuestFormat();
	const call = useGuestApi();
	const queries = useQueryClient();
	const navigate = useNavigate();
	const location = useLocation();
	// 開いたときの条件だけを使う。画面を進めても読み直さない
	const [link] = useState(() => readBookingLink(location.search));
	const origin = useMemo(
		() => ({
			sourceDishMediaId: link.dishMediaId,
			entryCode: link.entryCode,
			referredFromStoreId: link.fromStoreId,
			isFromStoreSite: link.isFromStoreSite,
		}),
		[link],
	);

	const [party, setParty] = useState({ partySize: clampParty(link.partySize ?? 2, page), childCount: 0 });
	const [date, setDate] = useState<string | null>(
		link.date && link.date >= page.firstDate && link.date <= page.lastDate ? link.date : null,
	);
	const [wanted, setWanted] = useState<number | null>(link.minute);
	const [courseId, setCourseId] = useState<string | null>(null);
	const [seatTypeId, setSeatTypeId] = useState<string | null>(null);
	const [contact, setContact] = useState<Contact>(emptyContact);
	const [wantedCouponId, setWantedCouponId] = useState<string | null>(null);
	const [busyMs, setBusyMs] = useState<number | null>(null);
	const [isBusy, setIsBusy] = useState(false);
	const [problem, setProblem] = useState<unknown>(null);

	const { hold, isRestored, take, extend, drop } = useHold(page.key, origin);
	useEffect(() => {
		if (!hold || !isRestored) return;
		// 読み直した後も、押さえている組の中身に画面を合わせる
		const { date: heldDate, minute } = format.split(hold.startMs, page.timeZone);
		setParty({ partySize: hold.partySize, childCount: hold.choice.childCount ?? 0 });
		setDate(heldDate);
		setWanted(minute);
		setCourseId(hold.choice.courses?.[0]?.courseId ?? null);
		setSeatTypeId(hold.choice.seatTypeId ?? null);
		// 復元は 1 度だけ。押さえ直したあとは、画面の側がすでに同じ値を持っている
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [isRestored]);

	const coupons = useStoreCoupons(page.key, hold && format.split(hold.startMs, page.timeZone).date);
	// 日を変えて使えなくなったクーポンは、選んだままにしない
	const couponId = coupons.find(({ id }) => id === wantedCouponId)?.id ?? null;

	const now = useNow(hold !== null);
	const isOver = hold !== null && hold.expiresMs <= now;
	const steps = bookingSteps(page, party.partySize);
	const asked = (location.state as { screen?: string } | null)?.screen ?? "time";
	const screen: Screen = !SCREENS.includes(asked)
		? "time"
		: asked === "wait" || hold
			? (asked as Screen)
			: // 読み直しなどで押さえが無くなっていたら、日時から
				"time";
	const heading = useRef<HTMLHeadingElement>(null);
	const isFirst = useRef(true);
	useEffect(() => {
		if (isFirst.current) {
			isFirst.current = false;
			return;
		}
		scrollTo({ top: 0 });
		heading.current?.focus({ preventScroll: true });
	}, [screen]);
	const go = (next: Screen, options: { replace?: boolean } = {}) => {
		setProblem(null);
		void navigate({ search: location.search }, { state: { screen: next }, replace: options.replace });
	};

	const choiceOf = (startMs: number, extra: Partial<HoldChoice> = {}): HoldChoice => {
		const course = page.courses.find(({ id }) => id === courseId);
		return {
			startMs,
			...party,
			seatTypeId,
			courses: course ? [{ courseId: course.id, quantity: course.priceUnit === "person" ? party.partySize : 1 }] : [],
			isShortStay: false,
			...extra,
		};
	};
	const pickTime = async (startMs: number, isShortStay = false) => {
		setProblem(null);
		setBusyMs(startMs);
		const picked = format.split(startMs, page.timeZone);
		setDate(picked.date);
		setWanted(picked.minute);
		try {
			await take(choiceOf(startMs, { isShortStay }));
			go(steps[steps.indexOf("time") + 1] ?? "contact");
		} catch (error) {
			setProblem(error);
			void queries.invalidateQueries({ queryKey: ["guest", "slots", page.key] });
			void queries.invalidateQueries({ queryKey: ["guest", "calendar", page.key] });
		} finally {
			setBusyMs(null);
		}
	};
	const holdAgain = async () => {
		if (!hold) return;
		setIsBusy(true);
		setProblem(null);
		try {
			await take(choiceOf(hold.startMs, { isShortStay: hold.choice.isShortStay }));
		} catch (error) {
			// 埋まっていたら日時の画面へ。近い時刻の案がそこに出る
			drop();
			go("time", { replace: true });
			setProblem(error);
		} finally {
			setIsBusy(false);
		}
	};
	const keepLonger = async () => {
		setIsBusy(true);
		try {
			await extend();
		} catch (error) {
			setProblem(error);
		} finally {
			setIsBusy(false);
		}
	};
	const saveCourse = async () => {
		if (!hold) return;
		setProblem(null);
		const before = hold.choice;
		const next = choiceOf(hold.startMs, { isShortStay: before.isShortStay });
		const isSame =
			before.seatTypeId === next.seatTypeId && before.courses?.[0]?.courseId === next.courses?.[0]?.courseId;
		if (isSame) return go("contact");
		setIsBusy(true);
		try {
			await take(next);
			go("contact");
		} catch (error) {
			setProblem(error);
		} finally {
			setIsBusy(false);
		}
	};
	const confirm = async (held: HeldSeat) => {
		const result = await call<GuestCreateResult>(tokenPathOf(held.token, "/confirm"), {
			method: "POST",
			body: { ...toContactBody(contact, format.locale), agreedPolicyId: held.terms?.policyId ?? null, couponId },
		});
		drop();
		if (result.payment) void navigate(`/pay/${result.payment.payToken}?next=/m/${result.token}`, { replace: true });
		else void navigate(`/m/${result.token}`, { replace: true, state: { isNew: true } });
	};
	/** クーポンが使えなかったときも、席は押さえたまま。選択を外すので、もう一度押せば付けずに予約が決まる */
	const refuse = (error: unknown) => {
		if (isCouponRefused(error)) setWantedCouponId(null);
		setProblem(error);
	};
	const submit = async () => {
		if (!hold) return;
		setIsBusy(true);
		setProblem(null);
		try {
			await confirm(hold);
		} catch (error) {
			const isGone = isReason(error, "invalid_transition", "full") || (isApiError(error) && error.kind === "not_found");
			if (!isGone) return refuse(error);
			// 押さえが先に外れていた。まだ空いていれば取り直して、そのまま決める。客に同じボタンを 2 回押させない
			drop();
			try {
				await confirm(await take(hold.choice));
			} catch (again) {
				if (isCouponRefused(again)) return refuse(again);
				go("time", { replace: true });
				setProblem(again);
			}
		} finally {
			setIsBusy(false);
		}
	};

	const problemNotice = problem !== null && (
		<div role="alert">
			<Notice tone="danger">
				<p>{t(guestProblem(problem))}</p>
			</Notice>
		</div>
	);
	const summary = hold
		? `${format.dateTime(hold.startMs, page.timeZone)}${t("listSeparator")}${format.people(hold.partySize)}`
		: "";
	const title = { time: "bookTitle", course: "courseTitle", contact: "contactTitle", wait: "waitTitle" } as const;
	const titleKey = screen === "course" && page.courses.length === 0 ? "seatTitle" : title[screen];

	return (
		<div className="flex flex-col gap-6 pt-6">
			<div className="flex flex-col gap-1">
				<p className="font-semibold text-ink-2">{page.storeName}</p>
				<h1 ref={heading} tabIndex={-1} className="text-title leading-title font-bold outline-none">
					{t(titleKey)}
				</h1>
			</div>
			{page.isPractice && (
				<Notice tone="warn">
					<p>{t("practice")}</p>
				</Notice>
			)}
			{screen === "time" && (
				<TimeStep
					page={page}
					party={{ ...party, courseId, seatTypeId }}
					onParty={setParty}
					date={date}
					onDate={(next) => {
						setProblem(null);
						setDate(next);
					}}
					wanted={wanted}
					busyMs={busyMs}
					chosenMs={hold && !isOver ? hold.startMs : null}
					problem={problemNotice}
					onPick={(slot) => void pickTime(slot.startMs, !slot.isAvailable)}
					onPickMs={(startMs) => void pickTime(startMs)}
					onPickSeat={setSeatTypeId}
					onWait={() => go("wait")}
				/>
			)}
			{screen === "wait" && date !== null && (
				<WaitForm
					page={page}
					date={date}
					party={party}
					seatTypeId={seatTypeId}
					courseId={courseId}
					around={wanted ?? USUAL_MINUTE}
					contact={contact}
					onContact={setContact}
				/>
			)}
			{hold && (screen === "course" || screen === "contact") && (
				<>
					<HoldBar
						summary={summary}
						expiresMs={hold.expiresMs}
						onChange={() => go("time")}
						onExtend={() => void keepLonger()}
						isExtending={isBusy}
					/>
					{isOver && (
						<Notice
							tone="warn"
							title={t("holdOverTitle")}
							action={
								<Button isBusy={isBusy} onClick={() => void holdAgain()} className="self-center">
									{t("holdAgain")}
								</Button>
							}>
							<p className="text-note">{t("holdOverBody")}</p>
						</Notice>
					)}
					{screen === "course" ? (
						<CourseStep
							page={page}
							partySize={party.partySize}
							courseId={courseId}
							seatTypeId={seatTypeId}
							onCourse={setCourseId}
							onSeatType={setSeatTypeId}
							onNext={() => void saveCourse()}
							onOtherTime={() => go("time")}
							problem={problemNotice}
							isTimeProblem={isReason(problem, "full", "too_late", "outside_hours")}
							isBusy={isBusy}
							isBlocked={isOver}
						/>
					) : (
						<ContactStep
							page={page}
							hold={hold}
							contact={contact}
							onContact={setContact}
							onSubmit={() => void submit()}
							coupons={
								coupons.length > 0 && <CouponPicker coupons={coupons} value={couponId} onChange={setWantedCouponId} />
							}
							problem={problemNotice}
							isBusy={isBusy}
							isBlocked={isOver}
						/>
					)}
				</>
			)}
		</div>
	);
}

function TimeStep({
	page,
	party,
	onParty,
	date,
	onDate,
	wanted,
	busyMs,
	chosenMs,
	problem,
	onPick,
	onPickMs,
	onPickSeat,
	onWait,
}: {
	page: GuestBookingPage;
	party: { partySize: number; childCount: number; courseId: string | null; seatTypeId: string | null };
	onParty: (party: { partySize: number; childCount: number }) => void;
	date: string | null;
	onDate: (date: string) => void;
	wanted: number | null;
	busyMs: number | null;
	chosenMs: number | null;
	problem: ReactNode;
	onPick: (slot: GuestSlot) => void;
	onPickMs: (startMs: number) => void;
	onPickSeat: (seatTypeId: string) => void;
	onWait: () => void;
}) {
	const t = useGuestT();
	const format = useGuestFormat();
	// 日をまだ選んでいない人には、いちばん早く空いている日を開く。休みの日の空の画面から始めない
	const opening = useCalendar(page.key, party, page.firstDate, stripEnd(page), date === null);
	useEffect(() => {
		if (date !== null || opening.isPending) return;
		const open = [...opening.days].find(([, state]) => state === "available" || state === "few");
		onDate(open?.[0] ?? page.firstDate);
	}, [date, opening, onDate, page.firstDate]);

	const slots = useSlots(page.key, party, date, wanted);
	const isEmpty = slots.data !== undefined && !hasOpenSlot(slots.data.slots);
	const isWantedTaken =
		wanted !== null &&
		slots.data !== undefined &&
		!slots.data.slots.some((slot) => slot.minute === wanted && slot.isAvailable);
	// 希望の時刻を聞いていない満席の日は、夕食の頃に近い案を出す
	const asked = useSlots(page.key, party, isEmpty && wanted === null ? date : null, USUAL_MINUTE);
	const alternatives = slots.data?.alternatives ?? asked.data?.alternatives ?? null;
	const canWait = page.isWaitlistOpen && (alternatives?.canWait ?? false);
	const emptyTitle =
		slots.data?.dayReason === "closed_day"
			? "dayClosedTitle"
			: slots.data?.dayReason === "full" || slots.data?.slots.some((slot) => slot.reason === "full")
				? "dayFullTitle"
				: "dayNoneTitle";
	return (
		<>
			<Block title={t("party")}>
				<PartyPicker {...party} min={page.minParty} max={page.maxParty} onChange={onParty} />
			</Block>
			<DayPicker
				storeKey={page.key}
				party={party}
				firstDate={page.firstDate}
				lastDate={page.lastDate}
				value={date}
				onChange={onDate}
			/>
			<Block title={t("time")} aside={date ? format.date(date) : undefined}>
				{problem}
				{slots.isError ? (
					<Notice tone="danger" action={<Button onClick={() => void slots.refetch()}>{t("retry")}</Button>}>
						<p>{t(guestProblem(slots.error))}</p>
					</Notice>
				) : !slots.data || date === null ? (
					<SlotGridSkeleton />
				) : (
					<div className="flex flex-col gap-6" aria-live="polite">
						{(isEmpty || isWantedTaken) && (
							<div className="flex flex-col gap-5">
								<p className="text-section font-bold">
									{isEmpty
										? t(emptyTitle, { date: format.date(date) })
										: t("slotGoneTitle", { time: format.clock(wanted!) })}
								</p>
								{alternatives && (
									<Alternatives
										alternatives={isEmpty ? alternatives : { ...alternatives, days: [], stores: [] }}
										busyMs={busyMs}
										date={date}
										partySize={party.partySize}
										fromStoreId={page.storeId}
										onPickTime={onPickMs}
										onPickDay={(day) => onPickMs(day.startMs)}
										onPickSeat={onPickSeat}
									/>
								)}
							</div>
						)}
						{!isEmpty && <TimePicker slots={slots.data.slots} chosenMs={chosenMs} busyMs={busyMs} onPick={onPick} />}
						{(isEmpty || isWantedTaken) && (canWait || page.storePhone) && (
							<div className="flex flex-col gap-2 sm:flex-row">
								{canWait && (
									<Button size="l" onClick={onWait}>
										{t("waitOpen")}
									</Button>
								)}
								{isEmpty && page.storePhone && <CallLink phone={page.storePhone} />}
							</div>
						)}
						{!isEmpty && (
							<p className="text-note text-ink-3">
								{page.confirmMode === "request" ? t("requestNote") : t("timeHint")}
							</p>
						)}
					</div>
				)}
			</Block>
		</>
	);
}

const stripEnd = (page: GuestBookingPage): string => {
	const end = new Date(Date.parse(`${page.firstDate}T00:00:00Z`) + 13 * 86_400_000).toISOString().slice(0, 10);
	return end < page.lastDate ? end : page.lastDate;
};
