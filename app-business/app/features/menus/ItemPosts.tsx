import type { ItemPosts as Posts, LinkedPost } from "@shared/contracts/menus";
import type { GuestPost } from "@shared/contracts/storeVideos";
import type { MenuItem } from "@shared/domain/menu";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Badge, Button, ErrorState, showToast, SkeletonRows } from "../../ui";
import { useWrite } from "../photos/useWrite";
import { videoMessages } from "../videos/messages";
import { PostPicture } from "../videos/PostTile";
import { menuKeys } from "./api";
import { menuMessages } from "./messages";
import { Panel } from "./Panel";
import { useWhen } from "./text";

const PAGE = 12;

/**
 * この料理のお客様の投稿。候補（料理の種類が同じ投稿）から店舗が確認して関連付け、取り消しもできる。
 * 投稿そのものを非表示にする操作は設けない（投稿の公開は投稿者が決める）。
 */
export function ItemPosts({
	item,
	categoryId,
}: {
	item: MenuItem;
	/** 入力中の料理の種類 */ categoryId: string | null;
}) {
	const t = useT(menuMessages);
	const { store } = useStore();
	const client = useQueryClient();
	const { write } = useWrite();
	const [busyId, setBusyId] = useState<string | null>(null);
	const queryKey = [...menuKeys.posts(store.id, item.id), item.dishCategory?.id];
	const { data, error, refetch, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery({
		queryKey,
		initialPageParam: null as string | null,
		queryFn: ({ signal, pageParam }) =>
			apiFetch<Posts>(storePath(store.id, `/menu-items/${item.id}/posts`), {
				signal,
				query: { limit: PAGE, ...(pageParam && { cursor: pageParam }) },
			}),
		getNextPageParam: (page) => page.candidates.nextCursor,
	});
	const linked = data?.pages[0].linked ?? [];
	const candidates = data?.pages.flatMap((page) => page.candidates.items) ?? [];
	const change = async (post: GuestPost, isLinking: boolean, isUndo = false) => {
		setBusyId(post.id);
		const result = await write(isLinking ? "PUT" : "DELETE", `/menu-items/${item.id}/posts/${post.id}`);
		if (result.ok) await client.invalidateQueries({ queryKey: menuKeys.posts(store.id, item.id) });
		setBusyId(null);
		if (!result.ok || isUndo) return;
		showToast({
			message: t(isLinking ? "postLinkedDone" : "postUnlinkedDone"),
			action: { label: t("undo"), onPress: () => void change(post, !isLinking, true) },
		});
	};
	const isCategoryChanged = categoryId !== (item.dishCategory?.id ?? null);
	return (
		<Panel title={t("posts")} description={t("postsHint")}>
			{error && !data ? (
				<ErrorState error={error} onRetry={() => void refetch()} />
			) : !data ? (
				<SkeletonRows count={2} />
			) : (
				<div className="flex flex-col gap-5">
					<Group title={t("postsLinked")} count={linked.length} empty={t("postsLinkedEmpty")}>
						{linked.map((post, index) => (
							<Post key={post.id} post={post}>
								{post.linkedBy === "author" ? (
									<Badge>{t("postByAuthor")}</Badge>
								) : (
									<Button
										aria-label={t("postUnlinkN", { n: index + 1 })}
										isBusy={busyId === post.id}
										onClick={() => busyId === null && void change(post, false)}>
										{t("postUnlink")}
									</Button>
								)}
							</Post>
						))}
					</Group>
					<Group
						title={t("postsCandidates")}
						hint={candidates.length > 0 && !isCategoryChanged ? t("postsCandidatesHint") : undefined}
						empty={t(
							isCategoryChanged ? "postsNeedSave" : item.dishCategory ? "postsCandidatesEmpty" : "postsNeedCategory",
						)}>
						{!isCategoryChanged &&
							candidates.map((post, index) => (
								<Post key={post.id} post={post}>
									<Button
										aria-label={t("postLinkN", { n: index + 1 })}
										isBusy={busyId === post.id}
										onClick={() => busyId === null && void change(post, true)}>
										{t("postLink")}
									</Button>
								</Post>
							))}
					</Group>
					{hasNextPage && !isCategoryChanged && (
						<Button className="self-center" isBusy={isFetchingNextPage} onClick={() => void fetchNextPage()}>
							{t("postMore")}
						</Button>
					)}
				</div>
			)}
		</Panel>
	);
}

function Group({
	title,
	count,
	hint,
	empty,
	children,
}: {
	title: string;
	count?: number;
	hint?: string;
	empty: string;
	children: false | readonly React.ReactNode[];
}) {
	return (
		<section aria-label={title} className="flex flex-col gap-2">
			<h3 className="flex items-baseline gap-2 text-body font-semibold">
				{title}
				{count !== undefined && <span className="text-note font-normal text-ink-3 tabular-nums">{count}</span>}
			</h3>
			{hint && <p className="text-note text-ink-3">{hint}</p>}
			{children && children.length > 0 ? (
				<ul className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-3">{children}</ul>
			) : (
				<p className="text-note text-ink-3">{empty}</p>
			)}
		</section>
	);
}

function Post({ post, children }: { post: GuestPost | LinkedPost; children: React.ReactNode }) {
	const t = useT(menuMessages);
	const text = useT(videoMessages);
	const when = useWhen();
	const picture = <PostPicture post={post} className="aspect-9/16 w-full" />;
	return (
		<li className="flex min-w-0 flex-col gap-1.5">
			{post.url ? (
				<a href={post.url} target="_blank" rel="noreferrer" aria-label={t("postOpen")} className="rounded-m">
					{picture}
				</a>
			) : (
				picture
			)}
			<span className="text-sub text-ink-3">
				{post.provider ? text(`provider_${post.provider}`) : when(post.addedMs)}
			</span>
			{children}
		</li>
	);
}
