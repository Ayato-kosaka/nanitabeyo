import type { GuestPayPage, PaySession } from "@shared/contracts/payments";
import { remainingUntil } from "@shared/domain/guestBooking";
import { toServiceTime } from "@shared/domain/serviceDate";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { Button, Checkbox, DemoBadge, Facts, Notice, Skeleton } from "../../../ui";
import { Block } from "../../guest/Block";
import { useGuestFormat, useGuestT } from "../../guest/format";
import { useNow } from "../../guest/HoldBar";
import { useMoney } from "../money";
import { PolicyTextView } from "../PolicyTextView";
import { payMessages } from "./messages";
import { TestCardForm } from "./TestCardForm";
import { payProblemOf, type Pay, type PayText } from "./usePay";

// 決済会社の部品は本物のときだけ読み込む。お試しの店では、よそと通信しない
const CardForm = lazy(() => import("./CardForm"));

/** 見出し。booking は «払うのか・登録だけか» と «すぐ決まるのか・店の返事を待つのか» で変える */
function titleOf({ purpose, dueNowMinor, isRequest }: GuestPayPage): PayText {
	if (purpose === "fee") return "titleFee";
	if (purpose === "card") return dueNowMinor > 0 ? "titleCardPay" : "titleCard";
	if (isRequest) return dueNowMinor > 0 ? "titleRequestPay" : "titleRequestCard";
	return dueNowMinor > 0 ? "titleBookingPay" : "titleBookingCard";
}
function submitOf({ purpose, dueNowMinor, isRequest }: GuestPayPage): PayText {
	if (purpose === "fee") return "submitFee";
	if (purpose === "card") return dueNowMinor > 0 ? "submitFee" : "submitOnlyCard";
	if (isRequest) return dueNowMinor > 0 ? "submitRequestPay" : "submitRequestCard";
	return dueNowMinor > 0 ? "submitPay" : "submitCard";
}

export function PayForm({ pay, data }: { pay: Pay; data: GuestPayPage }) {
	const t = useT(payMessages);
	const common = useGuestT();
	const format = useGuestFormat();
	const { purpose, reservation, store, currency, dueNowMinor, isMock } = data;
	const [isAgreed, setIsAgreed] = useState(false);
	const [session, setSession] = useState<PaySession | null>(null);
	const [isOpening, setIsOpening] = useState(false);
	const [problem, setProblem] = useState<PayText | null>(data.problem && `problem_${data.problem}`);
	const top = useRef<HTMLDivElement>(null);
	const isBooking = purpose === "booking";
	// 規定の文と同じ書き方にする。1 つの画面で「￥12,000」と「12,000円」が混ざらないように
	const money = useMoney(currency);
	const amount = money(dueNowMinor);

	/** 入力欄の下で断られても、理由が見える所まで戻す */
	const fail = (next: PayText | null) => {
		setProblem(next);
		if (next) requestAnimationFrame(() => top.current?.scrollIntoView({ block: "nearest" }));
	};
	const openCard = async () => {
		setIsOpening(true);
		setProblem(null);
		try {
			setSession(await pay.open());
			// 入力を始めたので、席を取っている時間が延びている
			void pay.page.refetch();
		} catch (error) {
			const reason = payProblemOf(error);
			fail(reason === "problem_try_again" ? "formFailed" : reason);
			if (reason === "problem_changed") void pay.page.refetch();
		} finally {
			setIsOpening(false);
		}
	};
	const agree = (isOn: boolean) => {
		setIsAgreed(isOn);
		if (isOn && !session) void openCard();
	};
	const { minute } = toServiceTime(new Date(reservation.startMs), reservation.timeZone, reservation.dayEndHour);
	const submitText = t(submitOf(data), { amount });
	return (
		<div className="flex flex-col gap-7 pt-6 pb-16">
			<div className="flex flex-col gap-1">
				<p className="font-semibold break-words text-ink-2">{store.name}</p>
				<h1 className="text-title leading-title font-bold">{t(titleOf(data))}</h1>
				{purpose === "card" && <p className="text-ink-2">{t("leadCard")}</p>}
				{purpose === "fee" && <p className="text-ink-2">{t("leadFee")}</p>}
				{isBooking ? (
					<SeatTimer
						expiresMs={data.expiresMs}
						timeZone={reservation.timeZone}
						onOver={() => void pay.page.refetch()}
					/>
				) : (
					<p className="text-note text-ink-3">
						{t("until", { time: format.moment(data.expiresMs, reservation.timeZone) })}
					</p>
				)}
			</div>
			<Facts
				items={[
					{
						label: t("when"),
						value: (
							<strong className="text-section">{`${format.date(reservation.serviceDate)} ${format.clock(minute)}`}</strong>
						),
					},
					{ label: t("party"), value: format.people(reservation.partySize) },
					...(reservation.courses.length > 0
						? [
								{
									label: t("course"),
									value: reservation.courses
										.map(({ name, quantity }) => t("courseCount", { name, n: quantity }))
										.join(common("listSeparator")),
								},
							]
						: []),
					{
						label: t("dueNow"),
						value: (
							<strong className="text-section">
								{dueNowMinor === 0 ? t("dueNowNone") : data.isRequest ? t("dueLater", { amount }) : amount}
							</strong>
						),
					},
					...(purpose === "fee" ? [] : [{ label: t("maxFee"), value: money(data.maxFeeMinor) }]),
				]}
			/>
			{data.isRequest && <p className="text-note text-ink-2">{t("requestNote")}</p>}
			<Block title={t("policy")}>
				{/* 要約は予約したときの約束（「今は請求されません」）。支払いを求める画面では、いまの話と矛盾する */}
				<PolicyTextView text={data.policy} hasSummary={purpose !== "fee"} />
			</Block>
			<div ref={top} className="flex scroll-mt-4 flex-col gap-4">
				<Checkbox
					label={purpose === "fee" ? t("agreeFee", { store: store.name, amount }) : data.policy.consent}
					checked={isAgreed}
					onChange={agree}
				/>
				{problem && (
					<div role="alert" className="flex flex-col items-start gap-3">
						<Notice tone="danger">{t(problem)}</Notice>
						{isAgreed && !session && !isOpening && <Button onClick={() => void openCard()}>{t("reload")}</Button>}
					</div>
				)}
			</div>
			{!isAgreed && <p className="text-note text-ink-3">{t("agreeFirst")}</p>}
			{isAgreed && (session || isOpening) && (
				<section className="flex flex-col gap-4">
					<div className="flex items-center gap-2.5">
						<h2 className="text-section font-bold">{t("card")}</h2>
						{isMock && <DemoBadge />}
					</div>
					{session?.isMock && <TestCardForm pay={pay} submitText={submitText} onProblem={fail} />}
					{session && !session.isMock && (
						<Suspense fallback={<Skeleton className="h-52" />}>
							<CardForm pay={pay} session={session} submitText={submitText} onProblem={fail} />
						</Suspense>
					)}
					{isOpening && <Skeleton className="h-52" />}
					{session && !session.isMock && <p className="text-note text-ink-3">{t("safe")}</p>}
				</section>
			)}
		</div>
	);
}

/** 席を取っている残り時間。毎秒は読み上げない */
function SeatTimer({ expiresMs, timeZone, onOver }: { expiresMs: number; timeZone: string; onOver: () => void }) {
	const t = useT(payMessages);
	const format = useGuestFormat();
	const now = useNow();
	const { isShort, isOver } = remainingUntil(expiresMs, now);
	const asked = useRef<number | null>(null);
	useEffect(() => {
		// 切れた瞬間に 1 回だけ聞き直す。続けて聞くと、時計の進んだ端末から何度も呼ぶことになる
		if (!isOver || asked.current === expiresMs) return;
		asked.current = expiresMs;
		onOver();
	}, [isOver, expiresMs, onOver]);
	return (
		<p role="timer" className={cx("text-note", isShort ? "font-bold text-warn" : "text-ink-3")}>
			{t("seatHeld", { time: format.moment(expiresMs, timeZone) })}
			{!isOver && `（${t("seatLeft", { left: format.left(expiresMs, now) })}）`}
		</p>
	);
}
