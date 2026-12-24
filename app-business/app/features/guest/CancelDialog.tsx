import type { GuestReservation } from "@shared/contracts/guestBooking";
import { useState } from "react";
import { isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { Button, Dialog, Field, Notice, Textarea } from "../../ui";
import { guestProblem, tokenPathOf, useCancelPreview, useGuestApi } from "./api";
import { useGuestFormat, useGuestT } from "./format";
import { manageMessages } from "./manageMessages";

/** 取り消す前に «いまいくらかかるか» を必ず見せる。見せた額より高くは請求しない（API が断って見せ直す） */
export function CancelDialog({
	token,
	booking,
	onClose,
	onCancelled,
}: {
	token: string;
	booking: GuestReservation;
	onClose: () => void;
	onCancelled: () => void;
}) {
	const t = useT(manageMessages);
	const common = useGuestT();
	const format = useGuestFormat();
	const call = useGuestApi();
	const preview = useCancelPreview(token, true);
	const [reason, setReason] = useState("");
	const [isBusy, setIsBusy] = useState(false);
	const [problem, setProblem] = useState<unknown>(null);
	const { data } = preview;

	const cancel = async () => {
		if (!data) return;
		setIsBusy(true);
		setProblem(null);
		try {
			await call(tokenPathOf(token, "/cancel"), {
				method: "POST",
				body: { reason: reason.trim() || null, shownFeeMinor: data.fee.feeMinor },
			});
			onCancelled();
		} catch (error) {
			setProblem(error);
			if (isApiError(error) && error.code === "FEE_CHANGED") void preview.refetch();
		} finally {
			setIsBusy(false);
		}
	};
	const money = (amount: number) => format.money(amount, data?.fee.currency ?? "JPY");
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("cancelTitle")}
			footer={
				<>
					<Button onClick={onClose}>{t("cancelKeep")}</Button>
					<Button
						variant="danger"
						isBusy={isBusy || (preview.isFetching && !preview.isError)}
						disabledReason={preview.isError ? common(guestProblem(preview.error)) : null}
						onClick={() => void cancel()}>
						{t("cancelConfirm")}
					</Button>
				</>
			}>
			<div className="flex flex-col gap-4">
				<p className="font-semibold">
					{format.dateTime(booking.startMs, booking.timeZone)}
					{common("listSeparator")}
					{format.people(booking.partySize)}
				</p>
				<div aria-live="polite" className="flex min-h-6 flex-col gap-1">
					{data && (
						<>
							<p className={data.fee.feeMinor > 0 ? "font-bold text-danger" : ""}>
								{data.fee.feeMinor > 0 ? t("cancelFee", { fee: money(data.fee.feeMinor) }) : t("cancelFree")}
							</p>
							{data.refund.refundMinor > 0 && <p>{t("cancelRefund", { amount: money(data.refund.refundMinor) })}</p>}
							{data.next && (
								<p className="text-note text-ink-3">
									{t("cancelNext", {
										time: format.dateTime(data.next.fromMs, booking.timeZone),
										fee: money(data.next.feeMinor),
									})}
								</p>
							)}
						</>
					)}
				</div>
				<Field label={t("cancelReason")} showOptional>
					<Textarea rows={2} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
				</Field>
				{problem !== null && (
					<div role="alert">
						<Notice tone="danger">
							<p>
								{isApiError(problem) && problem.code === "FEE_CHANGED"
									? t("cancelFeeChanged")
									: common(guestProblem(problem))}
							</p>
						</Notice>
					</div>
				)}
			</div>
		</Dialog>
	);
}
