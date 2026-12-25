import { useSearchParams } from "react-router";
import { CampaignQueue, QUEUES, type Queue } from "../../features/ads/ops/CampaignQueue";
import { adsOpsMessages } from "../../features/ads/ops/messages";
import { Payouts } from "../../features/ads/ops/Payouts";
import { useT } from "../../lib/i18n";
import { ChipGroup, Page } from "../../ui";

const TABS = [...(Object.keys(QUEUES) as Queue[]), "payouts"] as const;

/** 運営の «投稿の募集» の画面。詳細から戻ったときに同じ一覧を開くため、表示の切り替えは URL に持つ */
export default function OpsAdsScreen() {
	const t = useT(adsOpsMessages);
	const [params, setParams] = useSearchParams();
	const tab = TABS.find((value) => value === params.get("tab")) ?? "review";
	return (
		<Page title={t("title")}>
			<div className="flex max-w-[860px] flex-col gap-5">
				<ChipGroup
					label={t("view")}
					value={tab}
					onChange={(value) => setParams({ tab: value }, { replace: true })}
					options={TABS.map((value) => ({ value, label: t(`tab_${value}`) }))}
				/>
				{tab === "payouts" ? <Payouts /> : <CampaignQueue key={tab} queue={tab} />}
			</div>
		</Page>
	);
}
