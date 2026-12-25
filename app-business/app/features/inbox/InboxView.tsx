import { useCallback, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useLedger, useSubmit } from "../../offline";
import {
	Button,
	EmptyState,
	ErrorState,
	LinkTabs,
	List,
	Notice,
	Page,
	Panel,
	showToast,
	SkeletonRows,
} from "../../ui";
import { ledgerMessages } from "../ledger";
import { InboxRow } from "./InboxRow";
import { inboxMessages } from "./messages";
import { SECTION_KEYS } from "./sections";
import { useInbox, type InboxPart } from "./useInbox";

/** 受付管理。店舗が «確認済み» にするまで残る。お客様を待たせているものを上に出す */
export function InboxView({
	ledger,
	ledgerCount,
}: {
	/** 本日の台帳から分かる要対応の表 */
	ledger: ReactNode;
	ledgerCount: number;
}) {
	const t = useT(inboxMessages);
	const { store, isDemo } = useStore();
	const [params] = useSearchParams();
	const { open, done, today, isOffline } = useInbox();
	const isDoneShown = params.get("show") === "done";
	const root = `/app/${store.id}/inbox`;
	const parts = SECTION_KEYS.map((key) => [key, open[key]] as const);
	// 件数は «要対応» と同じ数え方。新しい予約の通知は、一覧に出すが数えない
	const openCount = ledgerCount + open.reply.count + open.check.count;
	const failed = parts.find(([, part]) => part.error)?.[1];
	const isPending = parts.some(([, part]) => part.isPending);
	return (
		<Page
			title={t("title")}
			lead={t("lead")}
			isDemo={isDemo}
			toolbar={
				<LinkTabs
					label={t("tabs")}
					items={[
						{ to: root, label: t("open"), count: isPending ? undefined : openCount, isActive: !isDoneShown },
						{ to: `${root}?show=done`, label: t("done"), isActive: isDoneShown },
					]}
				/>
			}>
			{isOffline && <Notice>{t(isDoneShown ? "offlineDone" : "offline")}</Notice>}
			{isDoneShown ? (
				done.error ? (
					<ErrorState error={done.error} onRetry={done.retry} />
				) : done.isPending ? (
					<SkeletonRows />
				) : done.entries.length === 0 ? (
					<EmptyState title={t("emptyDone")} body={t("emptyDoneBody")} />
				) : (
					<Panel>
						<Part part={done} today={today} isOffline={isOffline} label={t("done")} />
					</Panel>
				)
			) : failed ? (
				<ErrorState error={failed.error} onRetry={() => parts.forEach(([, part]) => part.retry())} />
			) : isPending ? (
				<SkeletonRows />
			) : openCount + open.news.count === 0 ? (
				<EmptyState title={t("emptyOpen")} body={t("emptyOpenBody")} />
			) : (
				<>
					{ledger}
					{parts
						.filter(([, part]) => part.entries.length > 0 || part.hasMore)
						.map(([key, part]) => (
							<Panel
								key={key}
								title={t(key)}
								description={t("count", { n: part.count })}
								aside={key === "news" && part.entries.length > 1 && <SeenAll part={part} today={today} />}>
								<Part part={part} today={today} isOffline={isOffline} label={t(key)} />
							</Panel>
						))}
				</>
			)}
		</Page>
	);
}

function Part({
	part,
	today,
	isOffline,
	label,
}: {
	part: InboxPart;
	today: string;
	isOffline: boolean;
	label: string;
}) {
	const t = useT(inboxMessages);
	return (
		<>
			<List label={label}>
				{part.entries.map((entry) => (
					<InboxRow key={entry.id} entry={entry} today={today} isOffline={isOffline} />
				))}
			</List>
			{part.hasMore && (
				<div className="flex justify-center py-3">
					<Button isBusy={part.isLoadingMore} onClick={part.loadMore}>
						{t("more")}
					</Button>
				</div>
			)}
		</>
	);
}

/** 知らせだけのものを 1 度に片付ける。返事待ちや困りごとは 1 件ずつ見るので、ここには入れない */
function SeenAll({ part, today }: { part: InboxPart; today: string }) {
	const t = useT(inboxMessages);
	const ledgerText = useT(ledgerMessages);
	const { can } = useStore();
	const ledger = useLedger();
	const submit = useSubmit();
	const { entries } = part;
	const press = useCallback(async () => {
		const done: string[] = [];
		for (const { id } of entries) {
			const result = await submit({ type: "inbox.resolve", id }, today);
			// 共用の端末で «だれ？» を閉じた
			if (!result) break;
			if (result.ok) done.push(result.mutationId);
		}
		if (done.length === 0) return;
		showToast({
			message: t("seenAllDone", { n: done.length }),
			action: {
				label: ledgerText("undo"),
				onPress: () => {
					for (const batchId of done) ledger.submit({ type: "batch.undo", batchId }, today);
				},
			},
		});
	}, [entries, submit, today, t, ledgerText, ledger]);
	if (!can("reservation:write")) return null;
	return <Button onClick={() => void press()}>{t("seenAll", { n: entries.length })}</Button>;
}
