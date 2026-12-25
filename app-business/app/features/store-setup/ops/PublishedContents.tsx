import type { Page as PageOf } from "@shared/contracts/common";
import { OPS_CONTENT_KINDS, type OpsContent, type OpsContentKind } from "@shared/contracts/ops";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { formatDate } from "../../../lib/time";
import {
	Button,
	ChipGroup,
	Dialog,
	EmptyState,
	ErrorState,
	Field,
	showToast,
	SkeletonRows,
	Textarea,
} from "../../../ui";
import { useSettingsSend } from "../api";
import { dateOf } from "../dates";
import { FormError } from "../SettingsPage";
import { contentKindNames, contentMessages } from "./reviewMessages";

/** 店舗が公開している内容。新しい順に見て、問題があるものの掲載を停止する */
export function PublishedContents() {
	const t = useT(contentMessages);
	const name = useT(contentKindNames);
	const [kind, setKind] = useState<OpsContentKind | "all">("all");
	const [stopping, setStopping] = useState<OpsContent | null>(null);
	const contents = useInfiniteQuery({
		queryKey: ["store-settings", "ops", "contents", kind],
		networkMode: "always",
		initialPageParam: undefined as string | undefined,
		queryFn: ({ pageParam, signal }) =>
			apiFetch<PageOf<OpsContent>>("/v1/admin/contents", {
				query: { kind: kind === "all" ? undefined : kind, cursor: pageParam, limit: 30 },
				signal,
			}),
		getNextPageParam: (page) => page.nextCursor ?? undefined,
	});
	const items = contents.data?.pages.flatMap((page) => page.items) ?? [];
	return (
		<div className="flex flex-col gap-5">
			<ChipGroup
				label={t("kind")}
				value={kind}
				onChange={setKind}
				options={[
					{ value: "all" as const, label: t("all") },
					...OPS_CONTENT_KINDS.map((value) => ({ value, label: name(value) })),
				]}
			/>
			{contents.isPending ? (
				<SkeletonRows />
			) : !contents.data ? (
				<ErrorState error={contents.error} onRetry={() => void contents.refetch()} />
			) : items.length === 0 ? (
				<EmptyState title={t("nonePublished")} />
			) : (
				<ul className="divide-y divide-line border-y border-line">
					{items.map((item) => (
						<li key={`${item.kind}:${item.id}`} className="flex flex-wrap items-start gap-4 py-4">
							{item.imageUrl && (
								<img
									src={item.imageUrl}
									alt={item.title ?? name(item.kind)}
									loading="lazy"
									className="aspect-4/3 w-40 shrink-0 rounded-s bg-surface-2 object-cover"
								/>
							)}
							<div className="flex min-w-[min(100%,14rem)] flex-1 flex-col gap-1">
								<p className="text-note text-ink-3">
									{[
										name(item.kind),
										t("publishedOn", {
											date: formatDate(dateOf(new Date(item.publishedMs).toISOString(), "Asia/Tokyo")),
										}),
									].join("・")}
								</p>
								<h3 className="text-body font-bold [overflow-wrap:anywhere]">{item.storeName}</h3>
								{item.title && <p className="text-body font-semibold [overflow-wrap:anywhere]">{item.title}</p>}
								{item.body && (
									<p className="text-body whitespace-pre-line text-ink-2 [overflow-wrap:anywhere]">{item.body}</p>
								)}
							</div>
							<Button onClick={() => setStopping(item)}>{t("stop")}</Button>
						</li>
					))}
				</ul>
			)}
			{contents.hasNextPage && (
				<Button
					className="self-start"
					isBusy={contents.isFetchingNextPage}
					onClick={() => void contents.fetchNextPage()}>
					{t("more")}
				</Button>
			)}
			{stopping && <StopDialog item={stopping} onClose={() => setStopping(null)} />}
		</div>
	);
}

function StopDialog({ item, onClose }: { item: OpsContent; onClose: () => void }) {
	const t = useT(contentMessages);
	const name = useT(contentKindNames);
	const { sendTo, isBusy } = useSettingsSend();
	const [reason, setReason] = useState("");
	const [error, setError] = useState<string | null>(null);
	const stop = async () => {
		setError(null);
		const result = await sendTo("POST", `/v1/admin/contents/${item.kind}/${item.id}/unpublish`, { reason });
		if (!result.ok) return setError(result.error);
		showToast({ message: t("stopped") });
		onClose();
	};
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("stopTitle")}
			footer={
				<Button
					variant="danger"
					isBusy={isBusy}
					disabledReason={reason.trim() ? null : t("stopReason")}
					onClick={() => void stop()}>
					{t("stop")}
				</Button>
			}>
			<p className="text-body text-ink-2">{t("stopBody", { name: item.storeName, kind: name(item.kind) })}</p>
			<FormError text={error} />
			<Field label={t("stopReason")} hint={t("stopReasonHint")}>
				<Textarea rows={3} value={reason} maxLength={300} onChange={(event) => setReason(event.target.value)} />
			</Field>
		</Dialog>
	);
}
