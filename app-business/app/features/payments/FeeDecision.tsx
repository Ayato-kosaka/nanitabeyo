import type { FeeActionInput, ReservationPaymentDetail } from "@shared/contracts/payments";
import { useState } from "react";
import { storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, ConfirmDialog, Field, Input, Notice, showToast } from "../../ui";
import { AmountInput } from "./AmountInput";
import { usePaymentsSend } from "./api";
import { paymentMessages } from "./messages";
import { useMoment, useMoney } from "./money";
import { cardText } from "./words";

/**
 * 来なかった・遅い取り消しのキャンセル料を、請求するか決める。
 * 額は決まりどおりが初めから入っていて、下げられるが上げられない（客が同意した額を越えない）。
 */
export function FeeDecision({ detail }: { detail: ReservationPaymentDetail }) {
	const t = useT(paymentMessages);
	const { store, canPress, requireOperator } = useStore();
	const { send, isBusy } = usePaymentsSend();
	const { fee, main, actions, reservationId } = detail;
	const money = useMoney(main?.currency ?? "JPY");
	const moment = useMoment(store);
	const [amountMinor, setAmountMinor] = useState<number | null>(actions.charge?.suggestedMinor ?? null);
	const [reason, setReason] = useState("");
	const [asking, setAsking] = useState<"charge" | "waive" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [hasTried, setHasTried] = useState(false);
	const { charge, waive } = actions;
	if (!charge && !waive) {
		// 0 円で済んだときも、なぜ 0 円なのかを言う
		return fee && fee.reason !== "charged" ? <p className="text-note text-ink-2">{t(`reason_${fee.reason}`)}</p> : null;
	}
	const canAct = canPress("guest_payment:charge");
	const range = charge && { min: money(charge.minMinor), max: money(charge.maxMinor) };
	const isInRange =
		charge !== null && amountMinor !== null && amountMinor >= charge.minMinor && amountMinor <= charge.maxMinor;

	const act = async (action: FeeActionInput["action"]) => {
		if (!(await requireOperator())) return setAsking(null);
		setError(null);
		const result = await send<ReservationPaymentDetail>(
			"POST",
			storePath(store.id, `/reservations/${reservationId}/cancellation-fee`),
			{ action, ...(action === "charge" ? { amountMinor } : {}), reason: reason.trim() || null },
		);
		setAsking(null);
		if (!result.ok) return setError(result.error);
		showToast({
			message:
				action === "waive"
					? t("waived")
					: result.data.paymentStatus === "fee_paid"
						? t("charged", { amount: money(amountMinor!) })
						: t("chargeSent"),
		});
	};
	return (
		<div className="flex flex-col gap-4 rounded-m border border-line-strong p-4">
			<div>
				<p className="text-section font-bold">{t("feeTitle")}</p>
				{charge && (
					<p className="text-note text-ink-2">
						{t("feeByRule", { amount: money(charge.suggestedMinor) })}
						<br />
						{t("untilDate", { date: moment.date(charge.untilMs) })}
					</p>
				)}
			</div>
			{error && (
				<div role="alert">
					<Notice tone="danger">{error}</Notice>
				</div>
			)}
			{canAct && (
				<>
					{charge && range && (
						<Field
							label={t("feeAmount")}
							hint={t("feeAmountHint", range)}
							error={hasTried && !isInRange ? t("feeRange", range) : null}>
							<AmountInput currency={main?.currency ?? "JPY"} value={amountMinor} onChange={setAmountMinor} />
						</Field>
					)}
					<Field label={t("feeReason")} hint={t("feeReasonHint")} showOptional>
						<Input maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} />
					</Field>
					<div className="flex flex-wrap gap-2">
						{charge && (
							<Button
								variant="primary"
								onClick={() => {
									setHasTried(true);
									if (isInRange) setAsking("charge");
								}}>
								{t("charge", { amount: money(amountMinor ?? 0) })}
							</Button>
						)}
						{waive && <Button onClick={() => setAsking("waive")}>{t("waive")}</Button>}
					</div>
				</>
			)}
			<ConfirmDialog
				isOpen={asking === "charge"}
				onClose={() => setAsking(null)}
				onConfirm={() => void act("charge")}
				isBusy={isBusy}
				isDanger={false}
				title={t("chargeTitle", { amount: money(amountMinor ?? 0) })}
				body={t("chargeBody", { card: cardText(main?.cardBrand ?? null, main?.cardLast4 ?? null) ?? t("card") })}
				confirmLabel={t("charge", { amount: money(amountMinor ?? 0) })}
			/>
			<ConfirmDialog
				isOpen={asking === "waive"}
				onClose={() => setAsking(null)}
				onConfirm={() => void act("waive")}
				isBusy={isBusy}
				isDanger={false}
				title={t("waiveTitle")}
				body={t("waiveBody")}
				confirmLabel={t("waive")}
			/>
		</div>
	);
}
