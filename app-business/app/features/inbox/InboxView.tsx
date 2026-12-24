import { useCallback } from "react";
import { useSearchParams } from "react-router";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useLedger, useSubmit } from "../../offline";
import { Button, EmptyState, ErrorState, LinkTabs, Notice, Page, showToast, SkeletonRows } from "../../ui";
import { ledgerMessages } from "../ledger";
import { InboxRow } from "./InboxRow";
import { inboxMessages } from "./messages";
import { SECTION_KEYS } from "./sections";
import { useInbox, type InboxPart } from "./useInbox";

/** 受付箱。店が «見た» にするまで残る。待たせている人がいるものを上に出す */
export function InboxView() {
	const t = useT(inboxMessages);
	const { store, isDemo } = useStore();
	const [params] = useSearchParams();
	const { open, done, today, isOffline } = useInbox();
	const isDoneShown = params.get("show") === "done";
	const root = `/app/${store.id}/inbox`;
	const parts = SECTION_KEYS.map((key) => [key, open[key]] as const);
	const openCount = parts.reduce((sum, [, part]) => sum + part.count, 0);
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
			{isOffline && (
				<div className="pb-4">
					<Notice>{t(isDoneShown ? "offlineDone" : "offline")}</Notice>
				</div>
			)}
			{isDoneShown ? (
				done.error ? (
					<ErrorState error={done.error} onRetry={done.retry} />
				) : done.isPending ? (
					<SkeletonRows />
				) : done.entries.length === 0 ? (
					<EmptyState title={t("emptyDone")} body={t("emptyDoneBody")} />
				) : (
					<Part part={done} today={today} isOffline={isOffline} label={t("done")} />
				)
			) : failed ? (
				<ErrorState error={failed.error} onRetry={() => parts.forEach(([, part]) => part.retry())} />
			) : isPending ? (
				<SkeletonRows />
			) : openCount === 0 ? (
				<EmptyState title={t("emptyOpen")} body={t("emptyOpenBody")} />
			) : (
				<div className="flex flex-col gap-8">
					{parts
						.filter(([, part]) => part.entries.length > 0 || part.hasMore)
						.map(([key, part]) => (
							<section key={key}>
								<div className="flex min-h-tap flex-wrap items-center justify-between gap-2">
									<h2 className="text-section font-bold">
										{t(key)}
										<span className="ml-2 font-normal text-ink-3">{part.count}</span>
									</h2>
									{key === "news" && part.entries.length > 1 && <SeenAll part={part} today={today} />}
								</div>
								<Part part={part} today={today} isOffline={isOffline} label={t(key)} />
							</section>
						))}
				</div>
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
			<ul aria-label={label} className="divide-y divide-line border-y border-line">
				{part.entries.map((entry) => (
					<InboxRow key={entry.id} entry={entry} today={today} isOffline={isOffline} />
				))}
			</ul>
			{part.hasMore && (
				<div className="flex justify-center pt-4">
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
