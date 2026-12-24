import { useState } from "react";
import { OpsAttention } from "../../features/billing/OpsAttention";
import { OpsContracts } from "../../features/billing/OpsContracts";
import { billingOpsMessages } from "../../features/billing/opsMessages";
import { useT } from "../../lib/i18n";
import { ChipGroup, Page } from "../../ui";

const TABS = ["attention", "contracts"] as const;

/** 運営の利用料の画面 */
export default function OpsBillingScreen() {
	const t = useT(billingOpsMessages);
	const [tab, setTab] = useState<(typeof TABS)[number]>("attention");
	return (
		<Page title={t("title")}>
			<div className="flex max-w-form flex-col gap-5">
				<ChipGroup
					label={t("view")}
					value={tab}
					onChange={setTab}
					options={TABS.map((value) => ({ value, label: t(`tab_${value}`) }))}
				/>
				{tab === "attention" ? <OpsAttention /> : <OpsContracts />}
			</div>
		</Page>
	);
}
