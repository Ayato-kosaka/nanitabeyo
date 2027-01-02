import type { ItemPost } from "@shared/contracts/menus";
import type { MenuItem } from "@shared/domain/menu";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Badge, Button, ConfirmDialog, ErrorState, showToast, SkeletonRows } from "../../ui";
import { useWrite } from "../photos/useWrite";
import { videoMessages } from "../videos/messages";
import { PostPicture } from "../videos/PostTile";
import { menuKeys } from "./api";
import { useItemPosts } from "./useItemPosts";
import { menuMessages } from "./messages";
import { Panel } from "./Panel";
import { useWhen } from "./text";

/**
 * この料理の投稿。候補（料理の種類が同じ投稿）から店舗が確認して関連付け、取り消しもできる。
 *
 * 【設計】お客様の投稿は、関連付けを取り消しても表示されたまま残るため、«元に戻す» を付ける（投稿の公開は投稿者が決める）。
 * 店舗が追加した投稿は、どの料理からも外すと表示されなくなり、関連付けの操作では元に戻せない。このため、外す操作は
 * «削除する» とし、先に結果を示して確認する。関連付けの取り消しも同じ結果になるため、«元に戻す» を付けない。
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
	const { data, error, refetch, hasNextPage, fetchNextPage, isFetchingNextPage } = useItemPosts(item);
	const linked = data?.pages[0].linked ?? [];
	const candidates = data?.pages.flatMap((page) => page.candidates.items) ?? [];
	/** 削除の確認を表示している、店舗が追加した投稿 */
	const [removing, setRemoving] = useState<ItemPost | null>(null);
	const change = async (post: ItemPost, isLinking: boolean, isUndo = false) => {
		setBusyId(post.id);
		const path = `/menu-items/${item.id}/posts/${post.id}`;
		const failed = t(isLinking ? "postLinkFailed" : post.isAddedByStore ? "postRemoveFailed" : "postUnlinkFailed");
		const result = await write(isLinking ? "PUT" : "DELETE", path, undefined, [], failed);
		if (result.ok) await client.invalidateQueries({ queryKey: menuKeys.posts(store.id, item.id) });
		setBusyId(null);
		if (!result.ok || isUndo) return;
		showToast({
			message: t(isLinking ? "postLinkedDone" : post.isAddedByStore ? "postRemovedDone" : "postUnlinkedDone"),
			action: post.isAddedByStore
				? undefined
				: { label: t("undo"), onPress: () => void change(post, !isLinking, true) },
		});
	};
	const isCategoryChanged = categoryId !== (item.dishCategory?.id ?? null);
	return (
		// 狭い幅では見出しの補足が折り返すため、見出し行の上下を広げる（1 行に収まる幅では、高さは変わらない）
		<Panel title={t("posts")} description={t("postsHint")} className="[&>:first-child]:py-3">
			{error && !data ? (
				<ErrorState error={error} onRetry={() => void refetch()} />
			) : !data ? (
				<SkeletonRows count={2} />
			) : (
				<div className="flex flex-col gap-5">
					<Group
						title={t("postsLinked")}
						count={linked.length}
						hint={linked.some(({ linkedBy }) => linkedBy === "author") ? t("postByAuthorHint") : undefined}
						empty={t("postsLinkedEmpty")}>
						{linked.map((post, index) => (
							<Post
								key={post.id}
								post={post}
								origin={
									post.linkedBy === "author" ? "postByAuthor" : post.isAddedByStore ? undefined : "postLinkedByStore"
								}>
								{post.linkedBy === "author" ? null : post.isAddedByStore ? (
									<Button
										className={POST_BUTTON}
										aria-label={t("postRemoveN", { n: index + 1 })}
										isBusy={busyId === post.id}
										onClick={() => busyId === null && setRemoving(post)}>
										{t("remove")}
									</Button>
								) : (
									<Button
										className={POST_BUTTON}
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
										className={POST_BUTTON}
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
			<ConfirmDialog
				isOpen={removing !== null}
				onClose={() => setRemoving(null)}
				onConfirm={() => {
					if (removing) void change(removing, false);
					setRemoving(null);
				}}
				title={t("postRemoveTitle")}
				body={t("postRemoveBody")}
				confirmLabel={t("remove")}
				cancelLabel={t("cancel")}
			/>
		</Panel>
	);
}

/** 投稿ごとに区分や状態の行数が異なっても、操作を同じ高さに並べる */
const POST_BUTTON = "mt-auto px-2!";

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
				<ul className="grid grid-cols-[repeat(auto-fill,minmax(144px,1fr))] gap-3">{children}</ul>
			) : (
				<p className="text-note text-ink-3">{empty}</p>
			)}
		</section>
	);
}

function Post({
	post,
	origin,
	children,
}: {
	post: ItemPost;
	/** 関連付けた投稿の区分。店舗が追加した投稿は、投稿の情報から示す */
	origin?: "postByAuthor" | "postLinkedByStore";
	children: React.ReactNode;
}) {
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
			<span className="flex flex-col text-sub whitespace-nowrap text-ink-3">
				<span>{post.provider ? text(`provider_${post.provider}`) : t("postInApp")}</span>
				<span className="tabular-nums">{when(post.addedMs)}</span>
			</span>
			{(origin || post.isAddedByStore || post.playback === "not_playable") && (
				<span className="flex flex-wrap gap-1">
					{origin && <Badge>{t(origin)}</Badge>}
					{post.isAddedByStore && <Badge>{t("postByStore")}</Badge>}
					{post.playback === "not_playable" && <Badge tone="danger">{text("notPlayable")}</Badge>}
				</span>
			)}
			{children}
		</li>
	);
}
