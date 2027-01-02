import type { GuestAlternatives, GuestBookingPage, GuestCreateResult } from "@shared/contracts/guestBooking";
import {
	bookingSteps,
	clampParty,
	couponsOn,
	GUEST_EMAIL_REQUIRED,
	USUAL_MINUTE,
	type BookingStep,
	type readBookingLink,
} from "@shared/domain/guestBooking";
import {
	checkContact,
	checkPerson,
	emptyContact,
	hasErrors,
	toContactBody,
	toPersonBody,
	type Contact,
	type ContactErrors,
} from "@shared/domain/guestContact";
import * as Crypto from "expo-crypto";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useAuth } from "@/contexts/AuthProvider";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { BookingFrame } from "@/features/booking/components/BookingFrame";
import { firstError, type Focus } from "@/features/booking/components/ContactForm";
import { ContactStep, needsAgreement, submitLabelOf } from "@/features/booking/components/ContactStep";
import { CourseStep } from "@/features/booking/components/CourseStep";
import { HoldBar } from "@/features/booking/components/HoldBar";
import { Notice, SecondaryButton } from "@/features/booking/components/parts";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import { TimeStep } from "@/features/booking/components/TimeStep";
import { WaitStep } from "@/features/booking/components/WaitStep";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useHold, type HeldSeat, type HoldChoice } from "@/features/booking/hooks/useHold";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useNow } from "@/features/booking/hooks/useNow";
import { deviceRegion, languageOf } from "@/features/booking/lib/contact";
import { useBookingFormat } from "@/features/booking/lib/format";
import { bookingProblem, errorCodeOf, isNotFound } from "@/features/booking/lib/problem";
import { useNeedsEmail } from "@/features/booking/lib/useNeedsEmail";
import { waitRange } from "@/features/booking/lib/waitRange";
import { loadLastContact, saveLastContact } from "@/features/booking/stores/lastContact";
import { useBookingsStore } from "@/features/booking/stores/useBookingsStore";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useAndroidHardwareBack } from "@/hooks/useAndroidHardwareBack";
import { useHaptics } from "@/hooks/useHaptics";
import { useLocale } from "@/hooks/useLocale";
import { useLogger } from "@/hooks/useLogger";
import i18n from "@/lib/i18n";

type Step = BookingStep | "wait";
const TITLE = { time: "bookTitle", course: "courseTitle", contact: "contactTitle", wait: "waitTitle" } as const;
const COUPON_REFUSED = "COUPON_NOT_USABLE";
/** 時刻が合わなかった断り。日時の画面へ戻すと、近い案が出る */
const TIME_PROBLEMS = ["full", "too_late", "outside_hours", "invalid_transition"];

/**
 * アプリの中の予約。3 画面まで（日時 → コースと席 → 連絡先）。選ぶもののない店では 2 画面で終わる。
 *
 * 【設計】3 つの画面を 1 つのルートの中で切り替える。ルートを分けると、途中の画面へ URL で直接入れてしまい
 * «押さえた席が無いのに連絡先を聞く» 画面ができる。戻るは 1 つ前の画面へ。入れた内容は消えない。
 */
export function ReserveFlow({
	api,
	page,
	link,
	isTimePicked,
	onLeave,
	onBooked,
	onWaiting,
	onOtherStore,
}: {
	api: BookingApi;
	page: GuestBookingPage;
	link: ReturnType<typeof readBookingLink>;
	/** 店のページで時刻を押してきたか。URL を開いただけの人の席は押さえない */
	isTimePicked: boolean;
	onLeave: () => void;
	onBooked: (result: GuestCreateResult) => void;
	onWaiting: () => void;
	onOtherStore: (store: GuestAlternatives["stores"][number], date: string, partySize: number) => void;
}) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const { locale } = useLocale();
	const { user } = useAuth();
	// API がメールアドレスを求めた（ログインの前に席を確保した場合など）ときは、ログインしていても必須とする
	const [isEmailAsked, setIsEmailAsked] = useState(false);
	const needsEmail = useNeedsEmail() || isEmailAsked;
	const { logFrontendEvent } = useLogger();
	const { successNotification, errorNotification } = useHaptics();
	const { upsert, upsertWait } = useBookingsStore.getState();

	const origin = useMemo(
		() => ({ sourceDishMediaId: link.dishMediaId, referredFromStoreId: link.fromStoreId }),
		[link.dishMediaId, link.fromStoreId],
	);
	const { hold, take, extend, drop } = useHold(api, page.key, origin);
	// 途中で閉じて開き直した人には、押さえている組の中身から始める
	const [resumed] = useState(hold?.choice);
	const [step, setStep] = useState<Step>("time");
	const [party, setParty] = useState({
		partySize: resumed?.partySize ?? clampParty(link.partySize ?? 2, page),
		childCount: resumed?.childCount ?? 0,
	});
	const resumedAt = resumed ? format.split(resumed.startMs, page.timeZone) : null;
	const [date, setDate] = useState<string | null>(
		resumedAt?.date ?? (link.date && link.date >= page.firstDate && link.date <= page.lastDate ? link.date : null),
	);
	const [wanted, setWanted] = useState<number | null>(resumedAt?.minute ?? link.minute);
	const [courseId, setCourseId] = useState<string | null>(resumed?.courses?.[0]?.courseId ?? null);
	const [seatTypeId, setSeatTypeId] = useState<string | null>(resumed?.seatTypeId ?? null);
	const [contact, setContact] = useState<Contact>(() =>
		emptyContact({ region: deviceRegion(), email: user?.email ?? "" }),
	);
	const offered = useLoad(page.key, (signal) => api.coupons(page.key, signal));
	const [chosenCouponId, setChosenCouponId] = useState<string | null>(null);
	const [isChecked, setIsChecked] = useState(false);
	const [isBusy, setIsBusy] = useState(false);
	const [problem, setProblem] = useState<unknown>(null);
	const [round, setRound] = useState(0);
	const [isTaking, setIsTaking] = useState(isTimePicked && !resumed);
	const hasTaken = useRef(false);
	const focusRef = useRef<Focus | null>(null);

	useEffect(() => {
		let isLeft = false;
		void loadLastContact(user?.id).then((person) => {
			// 先に打ち始めていたら、上書きしない
			if (person && !isLeft) setContact((now) => (now.name || now.phone ? now : { ...now, ...person }));
		});
		return () => {
			isLeft = true;
		};
	}, [user?.id]);
	useEffect(() => {
		logFrontendEvent({ event_name: "booking_step_view", error_level: "log", payload: { step, store: page.key } });
	}, [logFrontendEvent, page.key, step]);

	const coupons = hold ? couponsOn(offered.data?.items ?? [], format.split(hold.startMs, page.timeZone).date) : [];
	// 選んだあとで日を変えて期間の外になったら、付けずに予約する（選択肢からも消えている）
	const couponId = coupons.find(({ id }) => id === chosenCouponId)?.id ?? null;

	const now = useNow(hold !== null);
	const isOver = hold !== null && hold.expiresMs <= now;
	const steps = bookingSteps(page, party.partySize);
	const go = useCallback((next: Step) => {
		setProblem(null);
		setIsChecked(false);
		setStep(next);
	}, []);
	const back = () => {
		if (step === "time") onLeave();
		else if (step === "wait") go("time");
		else go(steps[steps.indexOf(step) - 1] ?? "time");
	};
	useAndroidHardwareBack(back);

	const refuse = (error: unknown) => {
		errorNotification();
		setProblem(error);
		// 席は押さえたまま。もう一度押せば、クーポンを付けずに予約が決まる
		if (errorCodeOf(error) === COUPON_REFUSED) setChosenCouponId(null);
		if (errorCodeOf(error) === GUEST_EMAIL_REQUIRED) {
			setIsEmailAsked(true);
			focusRef.current?.onFocusFactory("email")();
		}
		logFrontendEvent({
			event_name: "booking_refused",
			error_level: "log",
			payload: { step, store: page.key, reason: errorCodeOf(error) ?? "unknown" },
		});
	};
	const run = async (work: () => Promise<void>) => {
		setIsBusy(true);
		setProblem(null);
		try {
			await work();
		} catch (error) {
			refuse(error);
		} finally {
			setIsBusy(false);
		}
	};

	const choiceOf = (startMs: number, isShortStay = false): HoldChoice => {
		const course = page.courses.find(({ id }) => id === courseId);
		return {
			startMs,
			...party,
			seatTypeId,
			courses: course ? [{ courseId: course.id, quantity: course.priceUnit === "person" ? party.partySize : 1 }] : [],
			isShortStay,
		};
	};
	const pickTime = (startMs: number, isShortStay: boolean): Promise<void> => {
		const picked = format.split(startMs, page.timeZone);
		setDate(picked.date);
		setWanted(picked.minute);
		return run(async () => {
			try {
				await take(choiceOf(startMs, isShortStay));
			} catch (error) {
				setRound((count) => count + 1);
				throw error;
			}
			go(steps[1] ?? "contact");
		});
	};
	const takeWanted = (pick: { startMs: number; isShortStay: boolean } | null) => {
		if (hasTaken.current) return;
		hasTaken.current = true;
		if (pick) void pickTime(pick.startMs, pick.isShortStay).then(() => setIsTaking(false));
		else setIsTaking(false);
	};
	const backToTime = (error: unknown) => {
		drop();
		go("time");
		setRound((count) => count + 1);
		refuse(error);
	};
	const holdAgain = () =>
		run(async () => {
			try {
				await take(choiceOf(hold!.startMs, hold!.choice.isShortStay));
			} catch (error) {
				backToTime(error);
			}
		});
	const saveCourse = () => {
		const before = hold!.choice;
		const next = choiceOf(hold!.startMs, before.isShortStay);
		const isSame =
			before.seatTypeId === next.seatTypeId && before.courses?.[0]?.courseId === next.courses?.[0]?.courseId;
		if (isSame) go("contact");
		else
			void run(async () => {
				await take(next);
				go("contact");
			});
	};

	const agreed = hold !== null && needsAgreement(hold);
	const errorsNow = (): ContactErrors =>
		step === "wait"
			? checkPerson(contact, needsEmail)
			: checkContact(contact, page.questions, { needsAgreement: agreed, needsEmail });
	// 1 度押すまでは直す所を出さない。押したあとは、打つたびに消えていく
	const errors = isChecked ? errorsNow() : {};
	const isReady = () => {
		setIsChecked(true);
		const found = errorsNow();
		if (!hasErrors(found)) return true;
		errorNotification();
		const field = firstError(found);
		if (field) focusRef.current?.onFocusFactory(field)();
		return false;
	};

	const confirm = async (held: HeldSeat) => {
		const result = await api.confirm(held.token, {
			...toContactBody(contact, languageOf(locale)),
			agreedPolicyId: held.terms?.policyId ?? null,
			couponId,
		});
		drop();
		void saveLastContact(user?.id, contact);
		if (user)
			await upsert(user.id, {
				id: result.id,
				code: result.code,
				status: result.status,
				token: result.token,
				storeKey: page.key,
				restaurantId: page.restaurantId,
				storeName: page.storeName,
				timeZone: page.timeZone,
				startMs: held.startMs,
				endMs: held.endMs,
				partySize: held.partySize,
				isPractice: page.isPractice,
			});
		successNotification();
		logFrontendEvent({
			event_name: "booking_made",
			error_level: "log",
			payload: { store: page.key, status: result.status, party_size: held.partySize, has_coupon: couponId !== null },
		});
		onBooked(result);
	};
	const submit = () => {
		if (!isReady()) return;
		void run(async () => {
			try {
				await confirm(hold!);
			} catch (error) {
				const isGone = isNotFound(error) || ["invalid_transition", "full"].includes(errorCodeOf(error) ?? "");
				if (!isGone) throw error;
				// 押さえが先に外れていた。まだ空いていれば取り直して、そのまま決める。客に同じボタンを 2 回押させない
				try {
					await confirm(await take(hold!.choice, { isFresh: true }));
				} catch (again) {
					if (errorCodeOf(again) === COUPON_REFUSED) throw again;
					backToTime(again);
				}
			}
		});
	};

	const partyChoice = { ...party, courseId, seatTypeId };
	const waitDay = useLoad(
		step === "wait" && date ? `${page.key}|${date}|${JSON.stringify(partyChoice)}` : null,
		(signal) => api.slots(page.key, partyChoice, date!, null, signal),
	);
	const [chosenRange, setChosenRange] = useState<{ from: number; to: number } | null>(null);
	const range = waitRange(
		(waitDay.data?.slots ?? []).map(({ minute }) => minute),
		wanted ?? USUAL_MINUTE,
		chosenRange,
	);
	const [waitId] = useState(() => Crypto.randomUUID());
	const joinWaitlist = () => {
		if (!isReady()) return;
		void run(async () => {
			const wait = await api.joinWaitlist(page.key, {
				id: waitId,
				date: date!,
				fromMinute: range.from,
				toMinute: range.to,
				partySize: party.partySize,
				seatTypeId,
				courseId,
				...toPersonBody(contact, languageOf(locale)),
			});
			void saveLastContact(user?.id, contact);
			if (user) await upsertWait(user.id, { ...wait, id: waitId });
			successNotification();
			onWaiting();
		});
	};

	const isTimeProblem = TIME_PROBLEMS.includes(errorCodeOf(problem) ?? "");
	const notice =
		problem === null ? null : (
			<Notice tone="danger" testID="booking-problem">
				<Text style={styles.problem}>{bookingProblem(problem)}</Text>
				{step === "course" && isTimeProblem ? (
					<SecondaryButton label={i18n.t("Booking.otherTime")} onPress={() => go("time")} />
				) : null}
			</Notice>
		);
	const isHolding = hold !== null && (step === "course" || step === "contact");
	const title = step === "course" && page.courses.length === 0 ? "seatTitle" : TITLE[step];
	const footer = {
		time: null,
		course: (
			<SubmitButton
				label={i18n.t("Booking.next")}
				onPress={saveCourse}
				isBusy={isBusy}
				isDisabled={isOver}
				testID="booking-next"
			/>
		),
		contact: hold ? (
			<SubmitButton
				label={submitLabelOf(hold)}
				onPress={submit}
				isBusy={isBusy}
				isDisabled={isOver}
				testID="booking-submit"
			/>
		) : null,
		wait: (
			<SubmitButton
				label={i18n.t("Booking.waitSubmit")}
				onPress={joinWaitlist}
				isBusy={isBusy}
				testID="booking-wait-submit"
			/>
		),
	}[step];

	return (
		<BookingFrame
			title={i18n.t(`Booking.${title}`)}
			onBack={back}
			scrollKey={step}
			testID="reserve-screen"
			footer={
				footer ? (
					<>
						{notice}
						{footer}
					</>
				) : null
			}
			bar={
				isHolding ? (
					<HoldBar
						summary={`${format.dateTime(hold.startMs, page.timeZone)}${i18n.t("Booking.listSeparator")}${format.people(hold.partySize)}`}
						expiresMs={hold.expiresMs}
						onChange={() => go("time")}
						onExtend={() => void run(extend)}
						isExtending={isBusy}
					/>
				) : null
			}>
			{(focus) => {
				focusRef.current = focus;
				return (
					<>
						{step === "time" || step === "wait" ? (
							<Text {...localeTextProps(i18n.locale, styles.store)}>{page.storeName}</Text>
						) : null}
						{page.isPractice ? <Notice>{i18n.t("Booking.practice")}</Notice> : null}
						{isHolding && isOver ? (
							<Notice testID="booking-hold-over">
								<Text style={styles.overTitle}>{i18n.t("Booking.holdOverTitle")}</Text>
								<Text style={styles.over}>{i18n.t("Booking.holdOverBody")}</Text>
								<SecondaryButton
									label={i18n.t("Booking.holdAgain")}
									onPress={() => void holdAgain()}
									isDisabled={isBusy}
									testID="booking-hold-again"
								/>
							</Notice>
						) : null}
						{step === "time" ? (
							<TimeStep
								api={api}
								page={page}
								party={partyChoice}
								onParty={setParty}
								date={date}
								onDate={(next) => {
									setProblem(null);
									setDate(next);
								}}
								wanted={wanted}
								chosenMs={hold && !isOver ? hold.startMs : null}
								isBusy={isBusy}
								problem={notice}
								round={round}
								isTaking={isTaking}
								onTakeWanted={takeWanted}
								onPick={(startMs, isShortStay) => void pickTime(startMs, isShortStay)}
								onPickSeat={setSeatTypeId}
								onPickStore={(store) => onOtherStore(store, date!, party.partySize)}
								onWait={() => go("wait")}
							/>
						) : null}
						{step === "course" ? (
							<CourseStep
								page={page}
								partySize={party.partySize}
								courseId={courseId}
								seatTypeId={seatTypeId}
								onCourse={setCourseId}
								onSeat={setSeatTypeId}
							/>
						) : null}
						{step === "contact" && hold ? (
							<ContactStep
								page={page}
								hold={hold}
								contact={contact}
								errors={errors}
								needsEmail={needsEmail}
								onChange={(patch) => setContact((before) => ({ ...before, ...patch }))}
								coupons={coupons}
								couponId={couponId}
								onCoupon={setChosenCouponId}
								focus={focus}
							/>
						) : null}
						{step === "wait" && date ? (
							<WaitStep
								date={date}
								partySize={party.partySize}
								range={range}
								onRange={setChosenRange}
								contact={contact}
								errors={errors}
								needsEmail={needsEmail}
								onChange={(patch) => setContact((before) => ({ ...before, ...patch }))}
								focus={focus}
							/>
						) : null}
					</>
				);
			}}
		</BookingFrame>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		store: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimaryAlt },
		problem: { fontSize: 14, lineHeight: 21, color: c.dangerEmphasis },
		overTitle: { fontSize: 15, fontWeight: "700", color: c.warningText },
		over: { fontSize: 14, lineHeight: 21, color: c.warningText },
	});
