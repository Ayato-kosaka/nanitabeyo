import type { Page as PageOf } from "@shared/contracts/common";
import type { LeadView } from "@shared/contracts/leads";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { LeadCard } from "../../features/leads/LeadCard";
import { leadMessages } from "../../features/leads/messages";
import { apiFetch } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { Button, ChipGroup, EmptyState, ErrorState, Page, SkeletonRows } from "../../ui";

type Filter = "open" | "closed" | "spam";
const NONE = { open: "noneOpen", closed: "noneClosed", spam: "noneSpam" } as const;

/** 店舗向けサイトから届いた導入の申込み */
export default function OpsLeadsScreen() {
	const t = useT(leadMessages);
	const [status, setStatus] = useState<Filter>("open");
	const leads = useInfiniteQuery({
		// 書き込みの後は、店舗の申請と同じクエリの無効化で読み直す（store-setup/api.ts）
		queryKey: ["store-settings", "ops", "leads", status],
		networkMode: "always",
		initialPageParam: undefined as string | undefined,
		queryFn: ({ pageParam, signal }) =>
			apiFetch<PageOf<LeadView>>("/v1/admin/leads", { query: { status, cursor: pageParam }, signal }),
		getNextPageParam: (page) => page.nextCursor ?? undefined,
	});
	const items = leads.data?.pages.flatMap((page) => page.items) ?? [];
	return (
		<Page title={t("title")}>
			<div className="flex max-w-form flex-col gap-5">
				<p className="text-ink-2">{t("lead")}</p>
				<ChipGroup
					label={t("filter")}
					value={status}
					onChange={setStatus}
					options={(["open", "closed", "spam"] as const).map((value) => ({ value, label: t(value) }))}
				/>
				{leads.isPending && <SkeletonRows />}
				{leads.isError && !leads.data && <ErrorState error={leads.error} onRetry={() => void leads.refetch()} />}
				{leads.data && items.length === 0 && <EmptyState title={t(NONE[status])} />}
				{items.map((lead) => (
					// 保存した後は、保存した値で入力欄を作り直す
					<LeadCard key={`${lead.id}:${lead.status}:${lead.operatorNote ?? ""}`} lead={lead} />
				))}
				{leads.hasNextPage && (
					<Button className="self-start" isBusy={leads.isFetchingNextPage} onClick={() => void leads.fetchNextPage()}>
						{t("more")}
					</Button>
				)}
			</div>
		</Page>
	);
}
