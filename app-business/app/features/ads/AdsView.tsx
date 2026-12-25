import { useT } from "../../lib/i18n";
import { EmptyState, ErrorState, LinkButton, List, ListRow, Notice, Page, Section, SkeletonRows } from "../../ui";
import { useStoreLink } from "../analytics/format";
import { adsMessages } from "./messages";
import { MoneyNotice, StatusBadge, useAdsText } from "./parts";
import { useCampaigns } from "./useAds";

/** 投稿の募集の一覧 */
export function AdsView() {
	const t = useT(adsMessages);
	const text = useAdsText();
	const link = useStoreLink();
	const { data: list, error, refetch } = useCampaigns();
	const createPath = link("ads/new");
	const verifyPath = link("verify");
	const createButton = list?.rule && createPath && (
		<LinkButton variant="primary" to={createPath}>
			{t("create")}
		</LinkButton>
	);
	return (
		<Page
			title={t("title")}
			lead={t("lead")}
			isDemo={list?.money === "fake"}
			actions={list && list.items.length > 0 && createButton}>
			{error && !list ? (
				<ErrorState error={error} onRetry={() => void refetch()} />
			) : !list ? (
				<SkeletonRows />
			) : (
				<div className="flex max-w-[860px] flex-col gap-5">
					{!list.isVerified && (
						<Notice
							tone="warn"
							title={t("notVerifiedTitle")}
							action={verifyPath && <LinkButton to={verifyPath}>{t("toVerify")}</LinkButton>}>
							<p>{t("notVerifiedBody")}</p>
						</Notice>
					)}
					{!list.rule ? <Notice tone="warn" title={t("noRule")} /> : <MoneyNotice mode={list.money} />}
					{list.items.length === 0 ? (
						<EmptyState title={t("emptyTitle")} body={t("emptyBody")} action={createButton || undefined} />
					) : (
						<List label={t("title")}>
							{list.items.map((item) => (
								<ListRow
									key={item.id}
									to={link(`ads/${item.id}`) ?? undefined}
									title={
										<span className="flex flex-wrap items-center gap-2">
											<span className="min-w-0 break-words">{item.title}</span>
											<StatusBadge status={item.status} />
										</span>
									}
									description={[
										text.period(item),
										t("budgetOf", { amount: text.money(item.budgetMinor, item.currency) }),
										t("posts", { n: item.posts }),
									].join(" ／ ")}
								/>
							))}
						</List>
					)}
					<Section title={t("rulesTitle")}>
						<ul className="flex list-disc flex-col gap-1.5 pl-5 text-body text-ink-2">
							{(["rulePr", "ruleRank", "ruleFree", "ruleRefund"] as const).map((key) => (
								<li key={key}>{t(key)}</li>
							))}
						</ul>
					</Section>
				</div>
			)}
		</Page>
	);
}
