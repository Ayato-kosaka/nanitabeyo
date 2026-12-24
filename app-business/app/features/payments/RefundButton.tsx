import { REFUND_REASONS, type RefundReason } from "@shared/contracts/payments";
import { useState } from "react";
import { storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, Dialog, Field, Notice, Select, showToast } from "../../ui";
import { AmountInput } from "./AmountInput";
import { usePaymentsSend } from "./api";
import { paymentMessages } from "./messages";
import { useMoney } from "./money";

/** 決まりとは別に、店が選んで返す */
export function RefundButton({
	paymentId,
	maxMinor,
	currency,
}: {
	paymentId: string;
	maxMinor: number;
	currency: string;
}) {
	const t = useT(paymentMessages);
	// 窓を開くたびに 1 つ決める。送り直しても 1 回しか返らない
	const [refundId, setRefundId] = useState<string | null>(null);
	return (
		<>
			<Button className="self-start" onClick={() => setRefundId(crypto.randomUUID())}>
				{t("refund")}
			</Button>
			{refundId && (
				<RefundDialog
					key={refundId}
					refundId={refundId}
					paymentId={paymentId}
					maxMinor={maxMinor}
					currency={currency}
					onClose={() => setRefundId(null)}
				/>
			)}
		</>
	);
}

function RefundDialog({
	refundId,
	paymentId,
	maxMinor,
	currency,
	onClose,
}: {
	refundId: string;
	paymentId: string;
	maxMinor: number;
	currency: string;
	onClose: () => void;
}) {
	const t = useT(paymentMessages);
	const money = useMoney(currency);
	const { store, requireOperator } = useStore();
	const { send, isBusy } = usePaymentsSend();
	const [amountMinor, setAmountMinor] = useState<number | null>(maxMinor);
	const [reason, setReason] = useState<RefundReason>("adjustment");
	const [error, setError] = useState<string | null>(null);
	const isInRange = amountMinor !== null && amountMinor > 0 && amountMinor <= maxMinor;
	const amount = money(amountMinor ?? 0);
	const submit = async () => {
		if (!isInRange) return setError(t("feeRange", { min: money(1), max: money(maxMinor) }));
		if (!(await requireOperator())) return;
		const result = await send("POST", storePath(store.id, `/payments/${paymentId}/refunds`), {
			id: refundId,
			amountMinor,
			reason,
		});
		if (!result.ok) return setError(result.error);
		showToast({ message: t("refunded", { amount }) });
		onClose();
	};
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("refundTitle")}
			footer={
				<Button variant="danger" isBusy={isBusy} onClick={() => void submit()}>
					{t("refundConfirm", { amount })}
				</Button>
			}>
			<div className="flex flex-col gap-4">
				{error && (
					<div role="alert">
						<Notice tone="danger">{error}</Notice>
					</div>
				)}
				<Field label={t("refundAmount")} hint={t("refundHint", { max: money(maxMinor) })}>
					<AmountInput currency={currency} value={amountMinor} onChange={setAmountMinor} />
				</Field>
				<Field label={t("refundReason")}>
					<Select
						value={reason}
						onChange={setReason}
						options={REFUND_REASONS.map((value) => ({ value, label: t(`refund_${value}`) }))}
					/>
				</Field>
				<p className="text-note text-ink-3">{t("refundNote")}</p>
			</div>
		</Dialog>
	);
}
