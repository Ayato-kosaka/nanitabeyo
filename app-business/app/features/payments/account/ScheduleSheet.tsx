import { PAYOUT_SCHEDULES, type PayoutSchedule } from "@shared/contracts/payments";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { Button, Notice, RadioList, Sheet, showToast } from "../../../ui";
import { usePaymentsSend } from "../api";
import { accountMessages } from "./messages";
import { accountPath } from "./PayoutAccount";

export function ScheduleSheet({
	organizationId,
	current,
	onClose,
}: {
	organizationId: string;
	current: PayoutSchedule | null;
	onClose: () => void;
}) {
	const t = useT(accountMessages);
	const { send, isBusy } = usePaymentsSend();
	const [schedule, setSchedule] = useState<PayoutSchedule>(current ?? "manual");
	const [error, setError] = useState<string | null>(null);
	const save = async () => {
		const result = await send("PATCH", accountPath(organizationId), { payoutSchedule: schedule });
		if (!result.ok) return setError(result.error);
		showToast({ message: t("scheduleSaved") });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("schedule")}
			description={t("scheduleHint")}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void save()}>
					{t("save")}
				</Button>
			}>
			<div className="flex flex-col gap-4">
				{error && (
					<div role="alert">
						<Notice tone="danger">{error}</Notice>
					</div>
				)}
				<RadioList
					label={t("schedule")}
					value={schedule}
					onChange={setSchedule}
					options={PAYOUT_SCHEDULES.map((value) => ({
						value,
						label: t(`schedule_${value}`),
						description: t(`scheduleHint_${value}`),
					}))}
				/>
			</div>
		</Sheet>
	);
}
