import type { AdminCampaign, AdminCampaignList } from "@shared/contracts/ads";
import type { CampaignStatus } from "@shared/domain/ads/campaign";
import { useInfiniteQuery } from "@tanstack/react-query";
import { apiFetch } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { Button, EmptyState, ErrorState, List, ListRow, SkeletonRows } from "../../../ui";
import { MoneyNotice, StatusBadge, useAdsText } from "../parts";
import { adsOpsMessages } from "./messages";
import { opsAdsKey } from "./useOpsAds";

export const QUEUES = {
	review: ["in_review"],
	settle: ["settling"],
	running: ["awaiting_payment", "scheduled", "active", "paused", "ended"],
	all: null,
} as const satisfies Record<string, readonly CampaignStatus[] | null>;
export type Queue = keyof typeof QUEUES;

/** 店舗が提出した募集。古いものから並べる（先に提出した店舗を先に審査する） */
export function CampaignQueue({ queue }: { queue: Queue }) {
	const t = useT(adsOpsMessages);
	const text = useAdsText();
	const status = QUEUES[queue]?.join(",");
	const list = useInfiniteQuery({
		queryKey: opsAdsKey("list", queue),
		networkMode: "always",
		initialPageParam: undefined as string | undefined,
		queryFn: ({ pageParam, signal }) =>
			apiFetch<AdminCampaignList>("/v1/admin/ads/campaigns", { query: { status, cursor: pageParam }, signal }),
		getNextPageParam: (page) => page.nextCursor ?? undefined,
	});
	if (!list.data) {
		return list.isError ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : <SkeletonRows />;
	}
	const items = list.data.pages.flatMap((page) => page.items);
	const describe = (item: AdminCampaign) =>
		[item.organizationName, text.period(item), text.money(item.budgetMinor, item.currency)].join("・");
	return (
		<>
			<MoneyNotice mode={list.data.pages[0].money} />
			{items.length === 0 ? (
				<EmptyState title={t(`none_${queue}`)} />
			) : (
				<List label={t("listOf")}>
					{items.map((item) => (
						<ListRow
							key={item.id}
							to={`/ops/ads/${item.id}`}
							title={`${item.storeName}「${item.title}」`}
							description={describe(item)}
							trailing={<StatusBadge status={item.status} />}
						/>
					))}
				</List>
			)}
			{list.hasNextPage && (
				<Button className="self-start" isBusy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
					{t("more")}
				</Button>
			)}
		</>
	);
}
