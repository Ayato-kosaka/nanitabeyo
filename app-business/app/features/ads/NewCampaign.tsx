import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { ErrorState, LinkButton, Notice, Page, SkeletonRows } from "../../ui";
import { CampaignForm } from "./CampaignForm";
import { adsMessages } from "./messages";
import { useCampaigns } from "./useAds";

/** 新しい募集。規則が登録されていなければ、作成できないことを伝える */
export function NewCampaign() {
	const t = useT(adsMessages);
	const { store } = useStore();
	const { data: list, error, refetch } = useCampaigns();
	if (list?.rule) return <CampaignForm list={list} rule={list.rule} />;
	const backTo = { to: `/app/${store.id}/ads`, label: t("back") };
	return (
		<Page title={t("newTitle")} backTo={backTo} width="form">
			{list ? (
				<Notice tone="warn" title={t("noRule")} action={<LinkButton to={backTo.to}>{t("back")}</LinkButton>} />
			) : error ? (
				<ErrorState error={error} onRetry={() => void refetch()} />
			) : (
				<SkeletonRows />
			)}
		</Page>
	);
}
