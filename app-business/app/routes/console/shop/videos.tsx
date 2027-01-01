import type { GuestPost, StoreVideo, VideoList } from "@shared/contracts/storeVideos";
import type { StorePage } from "@shared/contracts/stores";
import { toServiceTime } from "@shared/domain/serviceDate";
import { useState } from "react";
import { useMenuCatalog } from "../../../features/menus/api";
import { useSettingsQuery } from "../../../features/store-setup/api";
import { AddPostSheet } from "../../../features/videos/AddPostSheet";
import { Count, HeldPosts, type HeldPost } from "../../../features/videos/HeldPosts";
import { videoMessages } from "../../../features/videos/messages";
import { GuestPostSheet, PostSheet, RegisterSheet } from "../../../features/videos/PostSheet";
import { POST_GRID, PostTile } from "../../../features/videos/PostTile";
import { hiddenReasonOf } from "../../../features/videos/status";
import { useGuestPosts, useVideos, type Videos } from "../../../features/videos/useVideos";
import { useLocale, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatDateShort } from "../../../lib/time";
import { Button, EmptyState, ErrorState, LinkButton, Notice, Page, Section, SkeletonRows, Tabs } from "../../../ui";

type Tab = "added" | "guest";

export default function VideosScreen() {
	const t = useT(videoMessages);
	const { store } = useStore();
	const videos = useVideos();
	const page = useSettingsQuery<StorePage>(store.id, "/page");
	const [tab, setTab] = useState<Tab>("added");
	const [isAdding, setIsAdding] = useState(false);
	const list = videos.data;
	const verify = <LinkButton to={`/app/${store.id}/verify`}>{t("toVerify")}</LinkButton>;
	const isPageHidden = list?.canPublish === true && page.data?.isPublished === false;
	return (
		<Page
			title={t("title")}
			lead={t("lead")}
			actions={
				list?.isLinked &&
				tab === "added" &&
				list.videos.length > 0 && <Button onClick={() => setIsAdding(true)}>{t("add")}</Button>
			}>
			{videos.error && !list ? (
				<ErrorState error={videos.error} onRetry={() => void videos.refetch()} />
			) : !list ? (
				<SkeletonRows />
			) : !list.isLinked ? (
				<EmptyState title={t("notLinkedTitle")} body={t("notLinkedBody")} action={verify} />
			) : (
				<div className="flex flex-col gap-4">
					{!list.canPublish && (
						<Notice tone="warn" action={verify}>
							{t("notPublicYet")}
						</Notice>
					)}
					{isPageHidden && (
						<Notice tone="warn" action={<LinkButton to={`/app/${store.id}/page`}>{t("toPage")}</LinkButton>}>
							{t("pageHidden")}
						</Notice>
					)}
					<Tabs<Tab>
						label={t("tabs")}
						items={[
							{ value: "added", label: t("tab_added") },
							{ value: "guest", label: t("tab_guest") },
						]}
						value={tab}
						onChange={setTab}>
						{tab === "added" ? (
							<AddedPosts
								list={list}
								videos={videos}
								isPublished={page.isPending ? null : page.data?.isPublished === true}
								onAdd={() => setIsAdding(true)}
							/>
						) : (
							<GuestPosts list={list} videos={videos} />
						)}
					</Tabs>
				</div>
			)}
			{list && isAdding && <AddPostSheet items={list.menuItems} videos={videos} onClose={() => setIsAdding(false)} />}
		</Page>
	);
}

/**
 * 店舗が追加した投稿。お客様に表示していない投稿を先頭にまとめ、表示中の投稿の件数に含めない。
 * 本人確認を待っている投稿の理由は、画面の上部でまとめて案内する
 */
function AddedPosts({
	list,
	videos,
	isPublished,
	onAdd,
}: {
	list: VideoList;
	videos: Videos;
	/** 店舗ページを公開しているか。確認中は null */
	isPublished: boolean | null;
	onAdd: () => void;
}) {
	const t = useT(videoMessages);
	const catalog = useMenuCatalog();
	const [opened, setOpened] = useState<{ id: string; sheet: "edit" | "register" } | null>(null);
	if (list.videos.length === 0)
		return (
			<EmptyState title={t("emptyTitle")} body={t("emptyBody")} action={<Button onClick={onAdd}>{t("add")}</Button>} />
		);
	// 店舗ページと料理を表示しているかを確認するまで、件数を示さない。読み込めなかった場合は、表示中とは書かない
	if (catalog.isPending || isPublished === null) return <SkeletonRows />;
	const names = new Map(list.menuItems.map((item) => [item.id, item.name]));
	const itemsOf = (video: StoreVideo) => video.menuItemIds.flatMap((id) => names.get(id) ?? []).join("、");
	const rows = list.videos.map((video) => ({ video, reason: hiddenReasonOf(video, catalog.data) }));
	const held = rows.flatMap(({ video, reason }): HeldPost[] =>
		reason === null || reason === "pending"
			? []
			: [
					{
						video,
						reason,
						name: itemsOf(video) || video.dishName || t(reason === "item_deleted" ? "deletedDish" : "unnamed"),
					},
				],
	);
	const groups = [
		{ title: t(isPublished && catalog.data ? "shownTitle" : "addedTitle"), reason: null },
		{ title: t("pendingTitle"), reason: "pending" },
	].map(({ title, reason }) => ({
		title,
		posts: rows.filter((row) => row.reason === reason).map(({ video }) => video),
	}));
	const editing = list.videos.find((video) => video.id === opened?.id);
	const Editor = opened?.sheet === "register" ? RegisterSheet : PostSheet;
	return (
		<div className="flex flex-col gap-5">
			{held.length > 0 && (
				<HeldPosts posts={held} videos={videos} onChooseDish={({ id }) => setOpened({ id, sheet: "register" })} />
			)}
			{groups.map(
				({ title, posts }) =>
					posts.length > 0 && (
						<Section key={title} title={title} aside={<Count value={posts.length} />}>
							<ul className={POST_GRID}>
								{posts.map((video) => {
									const items = itemsOf(video);
									return (
										<PostTile
											key={video.id}
											post={video}
											label={t("openVideo", { name: items || video.dishName || t("unnamed") })}
											onOpen={() => setOpened({ id: video.id, sheet: "edit" })}>
											<span className="line-clamp-2 text-note font-semibold">{items || t("noItems")}</span>
											<span className="text-note text-ink-3">
												{t(video.provider ? `provider_${video.provider}` : "fromApp")}
											</span>
										</PostTile>
									);
								})}
							</ul>
						</Section>
					),
			)}
			{editing && (
				<Editor
					key={editing.id}
					video={editing}
					items={list.menuItems}
					videos={videos}
					onClose={() => setOpened(null)}
				/>
			)}
		</div>
	);
}

function GuestPosts({ list, videos }: { list: VideoList; videos: Videos }) {
	const t = useT(videoMessages);
	const locale = useLocale();
	const { store } = useStore();
	const posts = useGuestPosts();
	const [chosen, setChosen] = useState<GuestPost | null>(null);
	const all = posts.data?.pages.flatMap((page) => page.items) ?? [];
	const dateOf = (post: GuestPost) =>
		formatDateShort(toServiceTime(new Date(post.addedMs), store.timeZone, 24).serviceDate, locale);
	if (posts.error && !posts.data) return <ErrorState error={posts.error} onRetry={() => void posts.refetch()} />;
	if (!posts.data) return <SkeletonRows />;
	if (all.length === 0) return <EmptyState title={t("guestEmptyTitle")} body={t("guestEmptyBody")} />;
	return (
		<div className="flex flex-col gap-4">
			<p className="text-body text-ink-3">{t("guestBody")}</p>
			<ul className={POST_GRID}>
				{all.map((post) => (
					<PostTile
						key={post.id}
						post={post}
						label={t("guestOpen", { name: post.dishName ?? t("fromApp"), date: dateOf(post) })}
						onOpen={() => setChosen(post)}>
						{post.dishName && <span className="line-clamp-2 text-note font-semibold">{post.dishName}</span>}
						<span className="text-note text-ink-3">{t("postedOn", { date: dateOf(post) })}</span>
					</PostTile>
				))}
			</ul>
			{posts.hasNextPage && (
				<Button className="w-fit" isBusy={posts.isFetchingNextPage} onClick={() => void posts.fetchNextPage()}>
					{t("more")}
				</Button>
			)}
			{chosen && (
				<GuestPostSheet
					key={chosen.id}
					post={chosen}
					items={list.menuItems}
					videos={videos}
					onClose={() => setChosen(null)}
				/>
			)}
		</div>
	);
}
