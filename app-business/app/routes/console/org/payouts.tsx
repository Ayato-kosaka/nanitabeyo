import { OrgPage } from "../../../features/org/OrgPage";
import { accountMessages } from "../../../features/payments/account/messages";
import { PayoutAccount } from "../../../features/payments/account/PayoutAccount";
import { useT } from "../../../lib/i18n";

/** 受取口座（会社に 1 つ）と、入金の受け取り方 */
export default function PayoutsScreen() {
	const t = useT(accountMessages);
	return (
		<OrgPage title={t("title")} lead={t("lead")} permission="payout:read" width="form">
			{(organization) => <PayoutAccount organization={organization} />}
		</OrgPage>
	);
}
