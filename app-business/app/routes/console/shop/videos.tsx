import type { GuestPost, StoreVideo, VideoList } from "@shared/contracts/storeVideos";
import { useState } from "react";
import { toServiceTime } from "@shared/domain/serviceDate";
import { AddPostSheet } from "../../../features/videos/AddPostSheet";
import { Accounts } from "../../../features/videos/Accounts";
import { videoMessages } from "../../../features/videos/messages";
import { GuestPostSheet, PostSheet } from "../../../features/videos/PostSheet";
import { POST_GRID, PostTile } from "../../../features/videos/PostTile";
import { useGuestPosts, useVideos, type Videos } from "../../../features/videos/useVideos";
import { useLocale, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatDateShort } from "../../../lib/time";
import { Badge, Button, EmptyState, ErrorState, LinkButton, Notice, Page, SkeletonRows, Tabs } from "../../../ui";

type Tab = "shown" | "guest" | "accounts";

export default function VideosScreen() {
	const t = useT(videoMessages);
	const { store } = useStore();
	const videos = useVideos();
	const [tab, setTab] = useState<Tab>("shown");
	const [isAdding, setIsAdding] = useState(false);
	const list = videos.data;
	const verify = <LinkButton to={`/app/${store.id}/verify`}>{t("toVerify")}</LinkButton>;
	return (
		<Page
			title={t("title")}
			lead={t("lead")}
			actions={
				list?.isLinked &&
				tab === "shown" &&
				list.videos.length > 0 && (
					<Button variant="primary" onClick={() => setIsAdding(true)}>
						{t("add")}
					</Button>
				)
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
					<Tabs<Tab>
						label={t("tabs")}
						items={[
							{ value: "shown", label: t("tab_shown"), count: list.videos.length },
							{ value: "guest", label: t("tab_guest") },
							{ value: "accounts", label: t("tab_accounts"), count: list.accounts.length },
						]}
						value={tab}
						onChange={setTab}>
						{tab === "shown" ? (
							<Shown list={list} videos={videos} onAdd={() => setIsAdding(true)} />
						) : tab === "guest" ? (
							<GuestPosts list={list} videos={videos} />
						) : (
							<Accounts accounts={list.accounts} videos={videos} />
						)}
					</Tabs>
				</div>
			)}
			{list && isAdding && <AddPostSheet items={list.menuItems} videos={videos} onClose={() => setIsAdding(false)} />}
		</Page>
	);
}

function Shown({ list, videos, onAdd }: { list: VideoList; videos: Videos; onAdd: () => void }) {
	const t = useT(videoMessages);
	const [editingId, setEditingId] = useState<string | null>(null);
	const editing = list.videos.find((video) => video.id === editingId);
	const names = new Map(list.menuItems.map((item) => [item.id, item.name]));
	const itemsOf = (video: StoreVideo) => video.menuItemIds.flatMap((id) => names.get(id) ?? []).join("、");
	if (list.videos.length === 0)
		return (
			<EmptyState
				title={t("emptyTitle")}
				body={t("emptyBody")}
				action={
					<Button variant="primary" onClick={onAdd}>
						{t("add")}
					</Button>
				}
			/>
		);
	return (
		<>
			<ul className={POST_GRID}>
				{list.videos.map((video) => {
					const items = itemsOf(video);
					return (
						<PostTile
							key={video.id}
							post={video}
							isDimmed={!video.isPublished || video.playback === "not_playable"}
							label={t("openVideo", { name: items || video.dishName || t("fromApp") })}
							onOpen={() => setEditingId(video.id)}>
							<span className="flex flex-wrap gap-1.5">
								{video.isOfficial && <Badge tone="ok">{t("official")}</Badge>}
								{video.isPinned && <Badge>{t("pinned")}</Badge>}
								{!video.isPublished && <Badge>{t("hidden")}</Badge>}
								{video.playback === "not_playable" && <Badge tone="danger">{t("notPlayable")}</Badge>}
							</span>
							<span className="line-clamp-2 text-note font-semibold">{items || t("noItems")}</span>
							<span className="text-note text-ink-3">
								{t(video.provider ? `provider_${video.provider}` : "fromApp")}
							</span>
						</PostTile>
					);
				})}
			</ul>
			{editing && (
				<PostSheet
					key={editing.id}
					video={editing}
					items={list.menuItems}
					videos={videos}
					onClose={() => setEditingId(null)}
				/>
			)}
		</>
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
						label={`${post.dishName ?? t("fromApp")} ${t("postedOn", { date: dateOf(post) })}`}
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
