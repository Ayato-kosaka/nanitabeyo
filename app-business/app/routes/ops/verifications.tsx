import { useState } from "react";
import type { VerificationReview } from "@shared/contracts/stores";
import { opsMessages } from "../../features/store-setup/ops/messages";
import { ReviewList, StatusFilter } from "../../features/store-setup/ops/parts";
import { VerificationCard } from "../../features/store-setup/ops/VerificationCard";
import { useT } from "../../lib/i18n";
import { Page } from "../../ui";

export default function OpsVerificationsScreen() {
	const t = useT(opsMessages);
	const [status, setStatus] = useState<"pending" | "done">("pending");
	return (
		<Page
			title={t("verifications")}
			lead={t("verificationsLead")}
			actions={<StatusFilter value={status} onChange={setStatus} />}>
			<div className="max-w-form">
				<ReviewList<VerificationReview> path="verifications" status={status}>
					{(item) => <VerificationCard item={item} />}
				</ReviewList>
			</div>
		</Page>
	);
}
