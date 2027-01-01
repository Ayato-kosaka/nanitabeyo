import type { Page as PageOf } from "@shared/contracts/common";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { apiFetch } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { Button, EmptyState, ErrorState, List, SkeletonRows } from "../../../ui";
import { contentMessages } from "./reviewMessages";

/** 公開中の内容と、停止中の内容の一覧。30 件ずつ読み込む */
export function ContentPages<T>({
	path,
	kind,
	empty,
	children,
}: {
	path: "contents" | "content-stops";
	kind?: string;
	empty: string;
	/** 1 件の行（li） */
	children: (item: T) => ReactNode;
}) {
	const t = useT(contentMessages);
	const contents = useInfiniteQuery({
		queryKey: ["store-settings", "ops", path, kind ?? null],
		networkMode: "always",
		initialPageParam: undefined as string | undefined,
		queryFn: ({ pageParam, signal }) =>
			apiFetch<PageOf<T>>(`/v1/admin/${path}`, { query: { kind, cursor: pageParam, limit: 30 }, signal }),
		getNextPageParam: (page) => page.nextCursor ?? undefined,
	});
	if (contents.isPending) return <SkeletonRows />;
	if (!contents.data) return <ErrorState error={contents.error} onRetry={() => void contents.refetch()} />;
	const items = contents.data.pages.flatMap((page) => page.items);
	return (
		<>
			{items.length === 0 ? <EmptyState title={empty} /> : <List>{items.map(children)}</List>}
			{contents.hasNextPage && (
				<Button
					className="self-start"
					isBusy={contents.isFetchingNextPage}
					onClick={() => void contents.fetchNextPage()}>
					{t("more")}
				</Button>
			)}
		</>
	);
}

/** SNS の投稿、切り取る前の写真、動画を、別の画面で開く */
export function OpenLink({ url, label }: { url: string; label: "openPost" | "openPhoto" | "openVideo" }) {
	const t = useT(contentMessages);
	return (
		<a
			href={url}
			target="_blank"
			rel="noreferrer"
			className="inline-flex min-h-tap w-fit items-center gap-1 text-body font-medium text-link hover-fine:underline hover-fine:underline-offset-4">
			{t(label)}
			<ExternalLink aria-hidden className="size-4" />
		</a>
	);
}

/** 画像・説明・操作を並べた 1 行 */
export function ContentRow({
	imageUrl,
	imageAlt,
	action,
	children,
}: {
	imageUrl: string | null;
	imageAlt: string;
	action: ReactNode;
	children: ReactNode;
}) {
	return (
		<li className="flex flex-wrap items-start gap-4 py-4">
			{imageUrl && (
				<img
					src={imageUrl}
					alt={imageAlt}
					loading="lazy"
					className="aspect-4/3 w-40 shrink-0 rounded-s bg-surface-2 object-cover"
				/>
			)}
			<div className="flex min-w-[min(100%,14rem)] flex-1 flex-col gap-1">{children}</div>
			{action}
		</li>
	);
}
