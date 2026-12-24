import { useState } from "react";
import type { ChangeRequestReview, DisputeReview } from "@shared/contracts/stores";
import { DisputeCard } from "../../features/store-setup/ops/DisputeCard";
import { opsMessages } from "../../features/store-setup/ops/messages";
import { ReviewList, StatusFilter } from "../../features/store-setup/ops/parts";
import { RequestCard } from "../../features/store-setup/ops/RequestCard";
import { useT } from "../../lib/i18n";
import { Page, Section } from "../../ui";

/** 店の申請（店名・住所・閉店・新しい店）と、同じ店の引き継ぎ */
export default function OpsReviewsScreen() {
	const t = useT(opsMessages);
	const [status, setStatus] = useState<"pending" | "done">("pending");
	return (
		<Page title={t("requests")}>
			<div className="flex max-w-form flex-col gap-5">
				<StatusFilter value={status} onChange={setStatus} />
				<Section title={t("requests")} description={t("requestsLead")}>
					<ReviewList<ChangeRequestReview> path="change-requests" status={status}>
						{(item) => <RequestCard item={item} />}
					</ReviewList>
				</Section>
				<Section title={t("disputes")} description={t("disputesLead")}>
					<ReviewList<DisputeReview> path="disputes" status={status}>
						{(item) => <DisputeCard item={item} />}
					</ReviewList>
				</Section>
			</div>
		</Page>
	);
}
