import type { PaymentRow, ReservationPaymentDetail } from "@shared/contracts/payments";
import { Copy } from "lucide-react";
import { storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Badge, Button, DemoBadge, ErrorState, Facts, Notice, Section, showToast, SkeletonRows } from "../../ui";
import { usePaymentsQuery } from "./api";
import { FeeDecision } from "./FeeDecision";
import { paymentMessages } from "./messages";
import { useMoment, useMoney } from "./money";
import { RefundButton } from "./RefundButton";
import { cardText, nowOf, TONES, whyOf } from "./words";

/**
 * #2197 予約 1 件のお金（預かったカード・受け取った額・キャンセル料・返金）。予約の詳細に、そのまま 1 行で置ける。
 * カードの決まりに当たっていない予約では何も出さない。
 */
export function ReservationPayment({ reservationId }: { reservationId: string }) {
	const { store, isDemo, can } = useStore();
	const isEnabled = !isDemo && can("guest_payment:read");
	const payment = usePaymentsQuery<ReservationPaymentDetail>(
		storePath(store.id, `/reservations/${reservationId}/payment`),
		{ isEnabled },
	);
	if (!isEnabled) return null;
	if (!payment.data) {
		return payment.isError ? (
			<ErrorState error={payment.error} onRetry={() => void payment.refetch()} />
		) : (
			<SkeletonRows count={3} />
		);
	}
	const { main, paymentStatus } = payment.data;
	if (!main && paymentStatus === "none") return null;
	return <Detail detail={payment.data} />;
}

/** 予約の詳細の画面に、見出しつきで置く。閲覧の権限が無い担当者には何も出さない */
export function ReservationPaymentSection({ reservationId }: { reservationId: string }) {
	const t = useT(paymentMessages);
	const { isDemo, can } = useStore();
	if (isDemo || !can("guest_payment:read")) return null;
	return (
		<Section title={t("title")}>
			<ReservationPayment reservationId={reservationId} />
		</Section>
	);
}

function Detail({ detail }: { detail: ReservationPaymentDetail }) {
	const t = useT(paymentMessages);
	const { store, canPress } = useStore();
	const { main, feePayment, unreturned, agreed, refunds, disputes, actions } = detail;
	const money = useMoney((main ?? feePayment)?.currency ?? agreed?.currency ?? "JPY");
	const moment = useMoment(store);
	const now = nowOf(detail);
	const rows = [main, feePayment, ...unreturned].filter((row) => row !== null);
	const sum = (pick: (row: (typeof rows)[number]) => number) => rows.reduce((total, row) => total + pick(row), 0);
	const received = sum((row) => row.capturedMinor);
	const returned = sum((row) => row.refundedMinor);
	const waiting = refunds.filter((row) => row.status === "pending").reduce((total, row) => total + row.amountMinor, 0);
	const failed = refunds.filter((row) => row.isUnreturned).reduce((total, row) => total + row.amountMinor, 0);
	const card = main && cardText(main.cardBrand, main.cardLast4);
	const why = ["fee_pending", "fee_failed", "failed"].includes(detail.paymentStatus)
		? whyOf((feePayment ?? main)?.failureCode ?? null)
		: null;
	const refundable = [main, feePayment].find((row) => row?.status === "succeeded" && heldOf(row) > 0);
	const facts = [
		...(card ? [{ label: t("card"), value: card }] : []),
		...(received > 0 ? [{ label: t("received"), value: money(received) }] : []),
		...(returned > 0 ? [{ label: t("returned"), value: money(returned) }] : []),
		...(waiting > 0 ? [{ label: t("refundPending"), value: money(waiting) }] : []),
		...(agreed ? [{ label: t("agreedMax"), value: money(agreed.maxFeeMinor) }] : []),
	];
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-col gap-1.5">
				<div className="flex flex-wrap items-center gap-2">
					<Badge tone={TONES[detail.paymentStatus]}>{t(`badge_${detail.paymentStatus}`)}</Badge>
					{detail.isDisputed && <Badge tone="danger">{t("badgeDisputed")}</Badge>}
					{detail.isMock && <DemoBadge />}
				</div>
				<p className="text-body font-semibold">{t(now.key, { amount: money(now.amountMinor) })}</p>
				{why && <p className="text-note text-ink-2">{t(why)}</p>}
			</div>
			{disputes
				.filter((dispute) => ["needs_response", "warning_needs_response"].includes(dispute.status))
				.map((dispute) => (
					<Notice key={dispute.id} tone="danger" title={t("disputeTitle")}>
						<p>{t("disputeBody", { amount: money(dispute.amountMinor) })}</p>
						{dispute.evidenceDueMs !== null && <p>{t("disputeDue", { at: moment.at(dispute.evidenceDueMs) })}</p>}
					</Notice>
				))}
			{failed > 0 && (
				<Notice tone="danger" title={t("refundFailed")}>
					{t("refundFailedBody", { amount: money(failed) })}
				</Notice>
			)}
			{facts.length > 0 && <Facts items={facts} />}
			<FeeDecision detail={detail} />
			{actions.link && (
				<div className="flex flex-col items-start gap-2">
					<div>
						<p className="text-body font-semibold">{t("linkTitle")}</p>
						<p className="text-note text-ink-3">{t("linkHint", { at: moment.at(actions.link.expiresMs) })}</p>
					</div>
					<CopyLink url={actions.link.url} />
				</div>
			)}
			{canPress("guest_payment:refund") &&
				unreturned.map((row) => (
					<RefundOf key={row.id} row={row} note={t("unreturned", { amount: money(heldOf(row)) })} />
				))}
			{actions.refund && refundable && canPress("guest_payment:refund") && (
				<RefundOf
					row={refundable}
					// 2 つ並ぶときだけ、どの支払いを返すボタンかを書く
					note={unreturned.length > 0 ? t("refundCurrent", { amount: money(heldOf(refundable)) }) : null}
				/>
			)}
			{agreed && (
				<details className="group text-note">
					<summary className="flex min-h-tap cursor-pointer items-center font-medium text-link hover-fine:underline hover-fine:underline-offset-4">
						{t("agreedText")}
					</summary>
					<div className="flex flex-col gap-1 rounded-m bg-surface-2 p-3">
						<p className="text-ink-3">{t("agreedAt", { at: moment.at(agreed.atMs) })}</p>
						{agreed.lines.map((line, index) => (
							<p key={index}>{line}</p>
						))}
					</div>
				</details>
			)}
		</div>
	);
}

/** 受け取ったうち、まだ返していない額 */
const heldOf = (row: PaymentRow) => row.capturedMinor - row.refundedMinor;

function RefundOf({ row, note }: { row: PaymentRow; note: string | null }) {
	return (
		<div className="flex flex-col items-start gap-2">
			{note && <p className="text-note text-ink-2">{note}</p>}
			<RefundButton paymentId={row.id} maxMinor={heldOf(row)} currency={row.currency} />
		</div>
	);
}

function CopyLink({ url }: { url: string }) {
	const t = useT(paymentMessages);
	return (
		<Button
			icon={<Copy aria-hidden className="size-5" />}
			onClick={() =>
				void navigator.clipboard
					.writeText(url)
					.then(() => showToast({ message: t("linkCopied") }))
					// 写せないブラウザでは、選んで写せるように出す
					.catch(() => window.prompt(t("linkTitle"), url))
			}>
			{t("linkCopy")}
		</Button>
	);
}
