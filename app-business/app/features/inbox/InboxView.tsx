import type { InboxEntry } from "@shared/contracts/inbox";
import { useCallback, useEffect, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useLedger, useSubmit } from "../../offline";
import { Button, EmptyState, ErrorState, LinkTabs, List, Notice, Page, Panel, showToast, SkeletonRows } from "../../ui";
import { ledgerMessages } from "../ledger";
import { InboxRow } from "./InboxRow";
import { inboxMessages } from "./messages";
import type { Attention } from "./attention";
import { kindOf, SECTION_KEYS } from "./sections";
import { useInbox, type InboxPart } from "./useInbox";

/** 受付管理。店舗が «確認済み» にするまで残る。お客様を待たせているものを上に出す */
export function InboxView({
	attention,
	ledger,
}: {
	/** 要対応の一覧。件数と並び順は、ホームと同じものを使う */
	attention: readonly Attention[];
	/** 本日の台帳から分かる要対応の表 */
	ledger: ReactNode;
}) {
	const t = useT(inboxMessages);
	const { store, isDemo } = useStore();
	const [params] = useSearchParams();
	const { open, done, today, isOffline } = useInbox();
	const isDoneShown = params.get("show") === "done";
	const root = `/app/${store.id}/inbox`;
	const parts = SECTION_KEYS.map((key) => [key, open[key]] as const);
	const groups = groupsOf([...open.reply.entries, ...open.check.entries], attention);
	const sections = parts.map(([key, part]) => {
		if (key === "news") return { key, part, groups: part.entries.map(singleOf), count: part.count };
		const isHere = (one: Pick<Attention, "kinds">) => (one.kinds[0] === "request") === (key === "reply");
		// まだ読み終えていない項目も、台帳にある件数で数える
		const waiting = attention.filter((one) => one.items.length > 0 && isHere(one)).length;
		const own = groups.filter((group) => isHere(group.attention));
		return { key, part, groups: own, count: Math.max(waiting, own.length) };
	});
	// 件数は «要対応» と同じ数え方。新しい予約の通知は、一覧に出すが数えない
	const openCount =
		attention.filter((one) => one.items.length === 0).length +
		sections.reduce((sum, { key, count }) => sum + (key === "news" ? 0 : count), 0);
	const targetId = params.get("item");
	const isTargetShown = groups.some((group) => group.entries.some((entry) => entry.id === targetId));
	const nextPart =
		targetId && !isTargetShown ? parts.find(([, part]) => part.hasMore && !part.isLoadingMore)?.[1] : null;
	const loadMore = nextPart?.loadMore;
	// ホームの «確認する» から開いた項目が、続きの頁にあるときは読み足す
	useEffect(() => loadMore?.(), [loadMore, openCount]);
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
						<Part
							part={done}
							groups={done.entries.map(singleOf)}
							today={today}
							isOffline={isOffline}
							label={t("done")}
						/>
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
					{sections
						.filter(({ groups: own, part }) => own.length > 0 || part.hasMore)
						.map(({ key, part, groups: own, count }) => (
							<Panel
								key={key}
								title={t(key)}
								description={t("count", { n: count })}
								aside={key === "news" && part.entries.length > 1 && <SeenAll part={part} today={today} />}>
								<Part part={part} groups={own} targetId={targetId} today={today} isOffline={isOffline} label={t(key)} />
							</Panel>
						))}
				</>
			)}
		</Page>
	);
}

/** 受付管理の 1 行。同じ予約の項目は 1 行にまとめる */
export type InboxGroup = {
	key: string;
	attention: Pick<Attention, "kinds" | "isDueToday" | "count">;
	entries: readonly [InboxEntry, ...InboxEntry[]];
};
const singleOf = (entry: InboxEntry): InboxGroup => ({
	key: entry.id,
	attention: { kinds: [kindOf(entry)], isDueToday: false },
	entries: [entry],
});
/** 要対応の一覧と同じまとめ方と並び順にする。一覧にまだ無い項目（受信した直後）は、末尾に 1 件ずつ出す */
function groupsOf(entries: readonly InboxEntry[], attention: readonly Attention[]): InboxGroup[] {
	const rest = new Map(entries.map((entry) => [entry.id, entry]));
	const groups = attention.flatMap((one): InboxGroup[] => {
		const [first, ...others] = one.items.flatMap((item) => rest.get(item.id) ?? []);
		for (const item of one.items) rest.delete(item.id);
		return first ? [{ key: one.key, attention: one, entries: [first, ...others] }] : [];
	});
	return [...groups, ...[...rest.values()].map(singleOf)];
}

function Part({
	part,
	groups,
	targetId,
	today,
	isOffline,
	label,
}: {
	part: InboxPart;
	groups: readonly InboxGroup[];
	/** URL で指定された項目。そこまで移動し、枠で示す */
	targetId?: string | null;
	today: string;
	isOffline: boolean;
	label: string;
}) {
	const t = useT(inboxMessages);
	return (
		<>
			<List label={label}>
				{groups.map((group) => (
					<InboxRow
						key={group.key}
						group={group}
						isTarget={group.entries.some((entry) => entry.id === targetId)}
						today={today}
						isOffline={isOffline}
					/>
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
