import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import type { AlertItem, AlertList } from "@shared/contracts/alerts";
import { alertMessages } from "../../../features/alerts/messages";
import { useSend } from "../../../features/org/api";
import { LineDown } from "../../../features/org/LineDown";
import { useWhen } from "../../../features/org/when";
import { apiFetch } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { AccountFrame } from "../../../shell/AccountFrame";
import {
	Badge,
	Button,
	ChipGroup,
	EmptyState,
	ErrorState,
	List,
	ListRow,
	Page,
	showToast,
	SkeletonRows,
} from "../../../ui";

const PATH = "/v1/business/me/alerts";

export default function MyNotificationsScreen() {
	const t = useT(alertMessages);
	const when = useWhen(Intl.DateTimeFormat().resolvedOptions().timeZone);
	const navigate = useNavigate();
	const [filter, setFilter] = useState<"all" | "unread">("all");
	const { send, isBusy } = useSend();
	const alerts = useInfiniteQuery({
		queryKey: ["people", PATH, filter],
		networkMode: "always",
		initialPageParam: undefined as string | undefined,
		queryFn: ({ pageParam, signal }) =>
			apiFetch<AlertList>(PATH, {
				query: { cursor: pageParam, isUnread: filter === "unread" ? "true" : undefined },
				signal,
			}),
		getNextPageParam: (page) => page.nextCursor ?? undefined,
	});
	const items = alerts.data?.pages.flatMap((page) => page.items) ?? [];
	const unreadCount = alerts.data?.pages[0]?.unreadCount ?? 0;
	const readAll = async () => {
		const result = await send("POST", `${PATH}/read`, {});
		if (!result.ok && result.error) showToast({ message: result.error, tone: "failed" });
	};
	const open = (item: AlertItem) => {
		// 既読にできなくても、開くのは止めない
		if (!item.isRead) void send("POST", `${PATH}/read`, { ids: [item.id] });
		void navigate(item.path);
	};
	return (
		<AccountFrame hasNav>
			<Page
				title={t("title")}
				lead={t("lead")}
				width="form"
				actions={
					unreadCount > 0 && (
						<Button isBusy={isBusy} onClick={() => void readAll()}>
							{t("readAll")}
						</Button>
					)
				}>
				<LineDown />
				<div className="flex flex-col gap-5">
					<ChipGroup
						label={t("title")}
						value={filter}
						onChange={setFilter}
						options={[
							{ value: "all", label: t("filterAll") },
							{ value: "unread", label: t("filterUnread") },
						]}
					/>
					{alerts.isPending ? (
						<SkeletonRows />
					) : !alerts.data ? (
						<ErrorState error={alerts.error} onRetry={() => void alerts.refetch()} />
					) : items.length === 0 ? (
						<EmptyState
							title={t(filter === "unread" ? "noneUnread" : "none")}
							body={filter === "all" && t("noneBody")}
						/>
					) : (
						<List label={t("title")}>
							{items.map((item) => (
								<ListRow
									key={item.id}
									onClick={() => open(item)}
									title={
										<span className="flex flex-wrap items-center gap-2">
											<span className={item.isRead ? "font-normal" : undefined}>{item.title}</span>
											{!item.isRead && <Badge tone="warn">{t("unread")}</Badge>}
										</span>
									}
									description={
										<span className="flex flex-col">
											{item.body && <span className="whitespace-pre-line text-ink-2">{item.body}</span>}
											<span>{[when.dateTime(item.createdAt), item.storeName ?? item.organizationName].join("・")}</span>
										</span>
									}
								/>
							))}
						</List>
					)}
					{alerts.hasNextPage && (
						<Button
							className="self-start"
							isBusy={alerts.isFetchingNextPage}
							onClick={() => void alerts.fetchNextPage()}>
							{t("more")}
						</Button>
					)}
				</div>
			</Page>
		</AccountFrame>
	);
}
