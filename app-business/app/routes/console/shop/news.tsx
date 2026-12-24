import { NEWS_STATUSES, newsStatusOf, type NewsStatus, type StoreNews } from "@shared/contracts/storeNews";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { toMoment } from "../../../features/news/draft";
import { newsMessages } from "../../../features/news/messages";
import { NewsSheet } from "../../../features/news/NewsSheet";
import { useNews } from "../../../features/news/useNews";
import { StorePicture } from "../../../features/photos/StorePicture";
import { useLocale, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatDateShort, formatMinute } from "../../../lib/time";
import {
	Badge,
	Button,
	EmptyState,
	ErrorState,
	LinkButton,
	Notice,
	Page,
	Section,
	SkeletonRows,
	type BadgeTone,
} from "../../../ui";

const TONES: Readonly<Record<NewsStatus, BadgeTone>> = {
	showing: "ok",
	scheduled: "warn",
	hidden: "neutral",
	ended: "neutral",
};

export default function NewsScreen() {
	const t = useT(newsMessages);
	const { store } = useStore();
	const news = useNews();
	const [opened, setOpened] = useState<StoreNews | "new" | null>(null);
	const list = news.data;
	const now = Date.now();
	const verify = <LinkButton to={`/app/${store.id}/verify`}>{t("toVerify")}</LinkButton>;
	const create = (
		<Button variant="primary" onClick={() => setOpened("new")}>
			{t("create")}
		</Button>
	);
	return (
		<Page title={t("title")} lead={t("lead")} actions={list?.isLinked && list.news.length > 0 && create}>
			{news.error && !list ? (
				<ErrorState error={news.error} onRetry={() => void news.refetch()} />
			) : !list ? (
				<SkeletonRows />
			) : !list.isLinked ? (
				<EmptyState title={t("notLinkedTitle")} body={t("notLinkedBody")} action={verify} />
			) : (
				<div className="flex max-w-[860px] flex-col gap-6">
					{!list.canPublish && (
						<Notice tone="warn" action={verify}>
							{t("notPublicYet")}
						</Notice>
					)}
					{list.news.length === 0 ? (
						<EmptyState title={t("emptyTitle")} body={t("emptyBody")} action={create} />
					) : (
						NEWS_STATUSES.map((status) => {
							const rows = list.news.filter((row) => newsStatusOf(row, now) === status);
							return (
								rows.length > 0 && (
									<Section key={status} title={t(`status_${status}`)}>
										<ul className="divide-y divide-line border-y border-line">
											{rows.map((row) => (
												<NewsRow key={row.id} news={row} status={status} onOpen={() => setOpened(row)} />
											))}
										</ul>
									</Section>
								)
							);
						})
					)}
				</div>
			)}
			{opened && (
				<NewsSheet
					key={opened === "new" ? "new" : opened.id}
					news={opened === "new" ? null : opened}
					api={news}
					onClose={() => setOpened(null)}
				/>
			)}
		</Page>
	);
}

function NewsRow({ news, status, onOpen }: { news: StoreNews; status: NewsStatus; onOpen: () => void }) {
	const t = useT(newsMessages);
	const locale = useLocale();
	const { store } = useStore();
	const when = (ms: number, isEnd = false) => {
		const { date, minute } = toMoment(ms, store.timeZone, isEnd);
		return `${formatDateShort(date, locale)} ${formatMinute(minute)}`;
	};
	return (
		<li>
			<button
				type="button"
				onClick={onOpen}
				className="flex w-full items-center gap-3 py-3 text-left hover-fine:bg-surface-2">
				{news.image && <StorePicture image={news.image} className="size-16 shrink-0 rounded-m" />}
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="text-section font-bold [overflow-wrap:anywhere]">{news.title}</span>
					{news.body && <span className="line-clamp-1 text-body text-ink-2">{news.body}</span>}
					<span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-note text-ink-3">
						<Badge tone={TONES[status]}>{t(`status_${status}`)}</Badge>
						<span>{t("period", { from: when(news.startsMs), until: when(news.endsMs, true) })}</span>
						{news.showsOnBooking && <span>{t("onBooking")}</span>}
					</span>
				</span>
				<ChevronRight aria-hidden className="size-5 shrink-0 text-ink-3" />
			</button>
		</li>
	);
}
