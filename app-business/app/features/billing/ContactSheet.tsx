import type { BillingOverview } from "@shared/contracts/billing";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, Field, Input, Notice, Sheet, showToast } from "../../ui";
import { usePaymentsSend } from "../payments/api";
import { billingMessages } from "./messages";
import { billingPath } from "./words";

export function ContactSheet({
	organizationId,
	contact,
	onClose,
}: {
	organizationId: string;
	contact: BillingOverview["contact"];
	onClose: () => void;
}) {
	const t = useT(billingMessages);
	const { send, isBusy } = usePaymentsSend();
	const [name, setName] = useState(contact.name ?? "");
	const [error, setError] = useState<string | null>(null);
	const save = async () => {
		const { email, ccEmails } = contact;
		const result = await send("PUT", billingPath(organizationId, "/contact"), { name, email, ccEmails });
		if (!result.ok) return setError(result.error);
		showToast({ message: t("contactSaved") });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("billingName")}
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
				<Field label={t("billingName")} hint={t("billingNameHint", { name: contact.defaultName })}>
					<Input
						value={name}
						maxLength={100}
						placeholder={contact.defaultName}
						autoComplete="organization"
						onChange={(event) => setName(event.target.value)}
					/>
				</Field>
			</div>
		</Sheet>
	);
}
