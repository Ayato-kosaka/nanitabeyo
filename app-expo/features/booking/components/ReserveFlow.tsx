import type { GuestAlternatives, GuestBookingPage, GuestCreateResult } from "@shared/contracts/guestBooking";
import {
	BOOKING_STEPS,
	bookingSteps,
	clampParty,
	couponsOn,
	coursesForParty,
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
import type { PublicCoupon } from "@shared/contracts/coupons";
import * as Crypto from "expo-crypto";
import { Gift } from "lucide-react-native";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { ProseText } from "@/components/BalancedText";
import type { Palette } from "@/constants/Palette";
import { useAuth } from "@/contexts/AuthProvider";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { BookingFrame } from "@/features/booking/components/BookingFrame";
import { firstError, type Focus } from "@/features/booking/components/ContactForm";
import { ContactStep, needsAgreement, submitLabelOf } from "@/features/booking/components/ContactStep";
import { CouponPicker } from "@/features/booking/components/Coupons";
import { CourseStep } from "@/features/booking/components/CourseStep";
import { HoldBar } from "@/features/booking/components/HoldBar";
import { Notice, SecondaryButton } from "@/features/booking/components/parts";
import { StoreLine } from "@/features/booking/components/StoreLine";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import { TimeStep } from "@/features/booking/components/TimeStep";
import { WaitStep } from "@/features/booking/components/WaitStep";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useHold, type HeldSeat, type HoldChoice } from "@/features/booking/hooks/useHold";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useNow } from "@/features/booking/hooks/useNow";
import { deviceRegion, languageOf } from "@/features/booking/lib/contact";
import { couponText, sortCoupons } from "@/features/booking/lib/coupon";
import { quantityOf } from "@/features/booking/lib/coursePrice";
import { useBookingFormat } from "@/features/booking/lib/format";
import { bookingProblem, errorCodeOf, isNotFound } from "@/features/booking/lib/problem";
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
const TITLES = { time: "bookTitle", contact: "contactTitle", wait: "waitTitle" } as const;
const COUPON_REFUSED = "COUPON_NOT_USABLE";
/** 席を確保した直後に、クーポンの一覧を待つ上限。取得が遅くても、予約の手続きは止めない */
const COUPON_WAIT_MS = 3000;
/** 時刻が合わなかった断り。日時の画面へ戻すと、近い案が出る */
const TIME_PROBLEMS = ["full", "too_late", "outside_hours", "invalid_transition"];

/**
 * アプリの中の予約。3 画面まで（日時 → コース・席・クーポン → 連絡先）。選ぶもののない店では 2 画面で終わる。
 *
 * #2236 【設計】クーポンは連絡先の画面ではなく、コース・席と同じ「選ぶ」画面に置く。店舗詳細で特典を選んで来た場合は
 * 選択済みとし、ほかに選ぶものが無ければ、その画面を出さない。選択していない場合は「利用しない」とみなさず、選択を求める。
 *
 * 【設計】3 つの画面を 1 つのルートの中で切り替える。ルートを分けると、途中の画面へ URL で直接入れてしまい
 * «押さえた席が無いのに連絡先を聞く» 画面ができる。戻るは 1 つ前の画面へ。入れた内容は消えない。
 */
export function ReserveFlow({
	api,
	page,
	link,
	fromCouponId = null,
	isTimePicked,
	onLeave,
	onBooked,
	onWaiting,
	onOtherStore,
}: {
	api: BookingApi;
	page: GuestBookingPage;
	link: ReturnType<typeof readBookingLink>;
	/** 店舗詳細で選んだ特典 */
	fromCouponId?: string | null;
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
	/** undefined は、まだ選んでいない。null は「利用しない」 */
	const [chosenCouponId, setChosenCouponId] = useState<string | null | undefined>(fromCouponId ?? undefined);
	const [isCouponMissing, setIsCouponMissing] = useState(false);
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

	const usableOn = (items: readonly PublicCoupon[], startMs: number) =>
		sortCoupons(
			couponsOn(items, format.split(startMs, page.timeZone).date),
			format.split(Date.now(), page.timeZone).date,
		);
	const coupons = hold ? usableOn(offered.data?.items ?? [], hold.startMs) : [];
	const coupon = coupons.find(({ id }) => id === chosenCouponId) ?? null;
	// 選んだ後で日を変えて期間の外になったら、もう一度選ぶ。利用できるものが無い日は、付けずに予約する
	const couponId = coupons.length === 0 || chosenCouponId === null ? null : coupon?.id;

	const now = useNow(hold !== null);
	const isOver = hold !== null && hold.expiresMs <= now;
	const hasCourseChoice = bookingSteps(page, party.partySize).includes("course");
	const steps = BOOKING_STEPS.filter((name) => name !== "course" || hasCourseChoice || coupons.length > 0);
	const go = useCallback((next: Step) => {
		setProblem(null);
		setIsChecked(false);
		setIsCouponMissing(false);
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

	const course = page.courses.find(({ id }) => id === courseId) ?? null;
	const choiceOf = (startMs: number, isShortStay = false): HoldChoice => {
		return {
			startMs,
			...party,
			seatTypeId,
			courses: course ? [{ courseId: course.id, quantity: quantityOf(course.priceUnit, party.partySize) }] : [],
			isShortStay,
		};
	};
	const couponsSoon = (): Promise<readonly PublicCoupon[]> =>
		Promise.race([
			api.coupons(page.key).then(
				({ items }) => items,
				() => [],
			),
			new Promise<[]>((resolve) => setTimeout(() => resolve([]), COUPON_WAIT_MS)),
		]);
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
			const usable = usableOn(offered.data?.items ?? (offered.error ? [] : await couponsSoon()), startMs);
			const isDecided =
				usable.length === 0 || chosenCouponId === null || usable.some(({ id }) => id === chosenCouponId);
			go(hasCourseChoice || !isDecided ? "course" : "contact");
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
		if (couponId === undefined) {
			setIsCouponMissing(true);
			errorNotification();
			focusRef.current?.onFocusFactory("coupon")();
			return;
		}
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
		step === "wait" ? checkPerson(contact) : checkContact(contact, page.questions, agreed);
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
			couponId: couponId ?? null,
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
			payload: { store: page.key, status: result.status, party_size: held.partySize, has_coupon: Boolean(couponId) },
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
				<ProseText style={styles.problem}>{bookingProblem(problem)}</ProseText>
				{step === "course" && isTimeProblem ? (
					<SecondaryButton label={i18n.t("Booking.otherTime")} onPress={() => go("time")} />
				) : null}
			</Notice>
		);
	const isHolding = hold !== null && (step === "course" || step === "contact");
	const separator = i18n.t("Booking.listSeparator");
	// 選ぶ画面の名前には、その画面に出ているものだけを並べる
	const title =
		step !== "course"
			? i18n.t(`Booking.${TITLES[step]}`)
			: [
					coursesForParty(page.courses, party.partySize).length > 0 ? i18n.t("Booking.course") : null,
					page.seatTypes.length > 1 ? i18n.t("Booking.seat") : null,
					coupons.length > 0 ? i18n.t("Booking.coupon.title") : null,
				]
					.filter(Boolean)
					.join(separator);
	const seat = page.seatTypes.find(({ id }) => id === seatTypeId);
	const chosenText = [course?.name, seat?.name].filter(Boolean).join(separator);
	// 店舗詳細で選んだ特典を、選んでいる日に利用できるか
	const carried =
		typeof chosenCouponId === "string" ? offered.data?.items.find(({ id }) => id === chosenCouponId) : undefined;
	const couponNote =
		carried && date ? <CouponNote coupon={carried} isUsable={couponsOn([carried], date).length > 0} /> : null;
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
			title={title}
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
						summary={`${format.dateTime(hold.startMs, page.timeZone)}${separator}${format.people(hold.partySize)}`}
						// 選ぶ画面では、同じ内容が下に出ている
						choice={step === "contact" ? chosenText || null : null}
						benefit={coupon && couponText(coupon, format)}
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
							<StoreLine
								api={api}
								storeName={page.storeName}
								restaurantId={page.restaurantId}
								postId={link.dishMediaId}
							/>
						) : null}
						{page.isPractice ? <Notice>{i18n.t("Booking.practice")}</Notice> : null}
						{isHolding && isOver ? (
							<Notice testID="booking-hold-over">
								<Text style={styles.overTitle}>{i18n.t("Booking.holdOverTitle")}</Text>
								<ProseText style={styles.over}>{i18n.t("Booking.holdOverBody")}</ProseText>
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
								couponNote={couponNote}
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
							<>
								<CourseStep
									page={page}
									partySize={party.partySize}
									courseId={courseId}
									seatTypeId={seatTypeId}
									onCourse={setCourseId}
									onSeat={setSeatTypeId}
								/>
								<CouponPicker
									coupons={coupons}
									couponId={couponId}
									hasError={isCouponMissing}
									onCoupon={(id) => {
										setIsCouponMissing(false);
										setChosenCouponId(id);
									}}
									onLayout={focus.recordY("coupon")}
								/>
							</>
						) : null}
						{step === "contact" && hold ? (
							<ContactStep
								page={page}
								hold={hold}
								course={course}
								contact={contact}
								errors={errors}
								onChange={(patch) => setContact((before) => ({ ...before, ...patch }))}
								focus={focus}
							/>
						) : null}
						{step === "wait" && date ? (
							<WaitStep
								summary={`${format.date(date)}${separator}${format.people(party.partySize)}`}
								range={range}
								onRange={setChosenRange}
								contact={contact}
								errors={errors}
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

/** 選んで来た特典を、選んでいる日に利用できるか */
function CouponNote({ coupon, isUsable }: { coupon: PublicCoupon; isUsable: boolean }) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { headline, name, period } = couponText(coupon, useBookingFormat());
	if (isUsable)
		return (
			<View style={styles.coupon} testID="booking-coupon-usable">
				<Gift size={16} color={colors.textSecondary} style={styles.couponIcon} />
				<Text {...localeTextProps(i18n.locale, styles.couponText)}>
					{[i18n.t("Booking.coupon.using", { benefit: headline }), name].filter(Boolean).join("\n")}
				</Text>
			</View>
		);
	return (
		<Notice testID="booking-coupon-unusable">
			<View>
				<Text style={styles.overTitle}>{headline}</Text>
				{name ? <Text style={styles.over}>{name}</Text> : null}
				<Text style={styles.over}>{i18n.t("Booking.coupon.notOnDate")}</Text>
				<Text style={styles.over}>{period}</Text>
			</View>
		</Notice>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		coupon: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
		couponIcon: { marginTop: 2 },
		couponText: { flex: 1, fontSize: 13, lineHeight: 20, color: c.textSecondaryStrong },
		problem: { fontSize: 14, lineHeight: 21, color: c.dangerEmphasis },
		overTitle: { fontSize: 15, fontWeight: "700", color: c.warningText },
		over: { fontSize: 14, lineHeight: 21, color: c.warningText },
	});
