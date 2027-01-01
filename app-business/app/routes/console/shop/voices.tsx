import type { StorePage } from "@shared/contracts/stores";
import type { VoiceSummary } from "@shared/contracts/voices";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { useSettingsQuery } from "../../../features/store-setup/api";
import { voiceMessages } from "../../../features/voices/messages";
import { Reports } from "../../../features/voices/Reports";
import {
	replyVisibilityOf,
	useVoices,
	useVoiceSummary,
	VOICE_FILTERS,
	type VoiceFilter,
} from "../../../features/voices/useVoices";
import { Stars, VoiceRow } from "../../../features/voices/VoiceRow";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import {
	Button,
	ChipGroup,
	EmptyState,
	ErrorState,
	LinkButton,
	List,
	Notice,
	Page,
	SkeletonRows,
	Tabs,
} from "../../../ui";

type Tab = "voices" | "reports";

export default function VoicesScreen() {
	const t = useT(voiceMessages);
	const { store } = useStore();
	const [params, setParams] = useSearchParams();
	const summary = useVoiceSummary();
	const tab: Tab = params.get("tab") === "reports" ? "reports" : "voices";
	const counts = summary.data;
	const verify = <LinkButton to={`/app/${store.id}/verify`}>{t("toVerify")}</LinkButton>;
	return (
		<Page title={t("title")} lead={t("lead")}>
			{summary.error && !counts ? (
				<ErrorState error={summary.error} onRetry={() => void summary.refetch()} />
			) : !counts ? (
				<SkeletonRows />
			) : !counts.isLinked ? (
				<EmptyState title={t("notLinkedTitle")} body={t("notLinkedBody")} action={verify} />
			) : (
				<div className="flex flex-col gap-4">
					{!counts.canPublish && (
						<Notice tone="warn" action={verify}>
							{t("notPublicYet")}
						</Notice>
					)}
					<Tabs<Tab>
						label={t("tabs")}
						items={[
							{ value: "voices", label: t("tab_voices") },
							{ value: "reports", label: t("tab_reports"), count: counts.openReportCount },
						]}
						value={tab}
						onChange={(next) => setParams(next === "reports" ? { tab: next } : {}, { replace: true })}>
						{tab === "voices" ? <Voices summary={counts} /> : <Reports />}
					</Tabs>
				</div>
			)}
		</Page>
	);
}

function Voices({ summary }: { summary: VoiceSummary }) {
	const t = useT(voiceMessages);
	const [filter, setFilter] = useState<VoiceFilter>("all");
	const { store } = useStore();
	const voices = useVoices(filter);
	// 絞り込みによって結果が変わらないように、絞り込む前の一覧で判断する
	const all = useVoices("all");
	const page = useSettingsQuery<StorePage>(store.id, "/page");
	const visibility = replyVisibilityOf(page.data, all.data?.pages.flatMap(({ items }) => items) ?? []);
	const rows = voices.data?.pages.flatMap((page) => page.items) ?? [];
	const isEmpty = summary.reviewCount + summary.postCount === 0;
	return (
		<div className="flex flex-col gap-4">
			<p className="text-note text-ink-3">{t("note")}</p>
			{summary.canPublish && !isEmpty && visibility !== "shown" && visibility !== "unknown" && (
				<Notice
					tone="warn"
					action={visibility === "page_hidden" && <LinkButton to={`/app/${store.id}/page`}>{t("toPage")}</LinkButton>}>
					{t(`repliesHidden_${visibility}`)}
				</Notice>
			)}
			{!isEmpty && (
				<>
					<dl className="flex flex-wrap gap-x-8 gap-y-2">
						<div>
							<dt className="text-note text-ink-3">{t("average")}</dt>
							<dd className="text-section font-bold">
								{summary.averageRating === null ? "—" : <Stars rating={summary.averageRating} />}
							</dd>
						</div>
						<div>
							<dt className="text-note text-ink-3">{t("reviews")}</dt>
							<dd className="text-section font-bold">{t("count", { n: summary.reviewCount })}</dd>
						</div>
						<div>
							<dt className="text-note text-ink-3">{t("posts")}</dt>
							<dd className="text-section font-bold">{t("count", { n: summary.postCount })}</dd>
						</div>
					</dl>
					<ChipGroup
						label={t("filterLabel")}
						options={VOICE_FILTERS.map((value) => ({ value, label: t(`filter_${value}`) }))}
						value={filter}
						onChange={setFilter}
					/>
				</>
			)}
			{voices.error && !voices.data ? (
				<ErrorState error={voices.error} onRetry={() => void voices.refetch()} />
			) : !voices.data ? (
				<SkeletonRows />
			) : rows.length === 0 ? (
				filter === "all" ? (
					<EmptyState title={t("emptyTitle")} body={t("emptyBody")} />
				) : (
					<EmptyState
						title={t("emptyFiltered")}
						action={<Button onClick={() => setFilter("all")}>{t("clearFilter")}</Button>}
					/>
				)
			) : (
				<>
					<List>
						{rows.map((voice) => (
							<VoiceRow
								key={`${voice.kind}-${voice.id}`}
								voice={voice}
								canPublish={summary.canPublish}
								visibility={visibility}
							/>
						))}
					</List>
					{voices.hasNextPage && (
						<Button className="w-fit" isBusy={voices.isFetchingNextPage} onClick={() => void voices.fetchNextPage()}>
							{t("more")}
						</Button>
					)}
				</>
			)}
		</div>
	);
}
