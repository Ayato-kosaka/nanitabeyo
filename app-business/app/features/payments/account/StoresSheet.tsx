import type { PaymentAccount } from "@shared/contracts/payments";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { Button, Checkbox, Notice, Sheet, showToast } from "../../../ui";
import { usePaymentsSend } from "../api";
import { accountMessages } from "./messages";
import { accountPath } from "./PayoutAccount";

export function StoresSheet({
	organizationId,
	stores,
	onClose,
}: {
	organizationId: string;
	stores: PaymentAccount["stores"];
	onClose: () => void;
}) {
	const t = useT(accountMessages);
	const { send, isBusy } = usePaymentsSend();
	const [chosen, setChosen] = useState(() => stores.filter((store) => store.isLinked).map((store) => store.id));
	const [error, setError] = useState<string | null>(null);
	const save = async () => {
		const result = await send("PUT", accountPath(organizationId, "/stores"), { storeIds: chosen });
		if (!result.ok) return setError(result.error);
		showToast({ message: t("storesSaved") });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("stores")}
			description={t("storesHint")}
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
				<div className="flex flex-col">
					{stores.map((store) => (
						<Checkbox
							key={store.id}
							label={store.name}
							checked={chosen.includes(store.id)}
							onChange={(isOn) =>
								setChosen((current) => (isOn ? [...current, store.id] : current.filter((id) => id !== store.id)))
							}
						/>
					))}
				</div>
			</div>
		</Sheet>
	);
}
