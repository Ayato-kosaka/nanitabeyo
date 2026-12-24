import type { PolicyList } from "@shared/contracts/payments";
import { useSearchParams } from "react-router";
import { usePaymentsQuery } from "../../../features/payments/api";
import { MoneyList } from "../../../features/payments/MoneyList";
import { policyMessages } from "../../../features/payments/policy/messages";
import { PolicyRules } from "../../../features/payments/policy/PolicyRules";
import { storePath } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { ErrorState, LinkTabs, Page, SkeletonRows } from "../../../ui";

/** カードの決まりと、店で動いているお客様のお金 */
export default function PaymentPolicyScreen() {
	const t = useT(policyMessages);
	const nav = useT(navMessages);
	const { store } = useStore();
	const [params] = useSearchParams();
	const isMoney = params.get("tab") === "money";
	const base = `/app/${store.id}/settings/payments`;
	const policies = usePaymentsQuery<PolicyList>(storePath(store.id, "/payment-policies"));
	return (
		<Page
			title={nav("paymentPolicy")}
			lead={t("lead")}
			isDemo={policies.data?.isMock}
			toolbar={
				<LinkTabs
					label={t("tabs")}
					className="h-tool"
					items={[
						{ to: base, label: t("tabRules"), isActive: !isMoney },
						{ to: `${base}?tab=money`, label: t("tabMoney"), isActive: isMoney },
					]}
				/>
			}>
			{isMoney ? (
				<MoneyList />
			) : policies.data ? (
				<PolicyRules list={policies.data} />
			) : policies.isError ? (
				<ErrorState error={policies.error} onRetry={() => void policies.refetch()} />
			) : (
				<SkeletonRows />
			)}
		</Page>
	);
}
