import type { GuestPost, StoreVideo, VideoMenuItem } from "@shared/contracts/storeVideos";
import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, ConfirmDialog, FormStack, Notice, Sheet, showToast } from "../../ui";
import { ItemPicker } from "./ItemPicker";
import { videoMessages } from "./messages";
import { PostPicture } from "./PostTile";
import type { Videos } from "./useVideos";

function Head({ post }: { post: Pick<GuestPost, "thumbnailUrl" | "provider" | "dishName" | "url"> }) {
	const t = useT(videoMessages);
	return (
		<div className="flex gap-3">
			<PostPicture post={post} className="aspect-4/5 w-24 shrink-0" />
			<div className="flex min-w-0 flex-col items-start gap-1">
				{post.dishName && <p className="text-body font-semibold">{post.dishName}</p>}
				<p className="text-note text-ink-3">{t(post.provider ? `provider_${post.provider}` : "fromApp")}</p>
				{post.url && (
					<a
						href={post.url}
						target="_blank"
						rel="noreferrer"
						className="inline-flex min-h-tap items-center gap-1 text-body font-semibold underline">
						{t("openOriginal")}
						<ExternalLink aria-hidden className="size-4" />
					</a>
				)}
			</div>
		</div>
	);
}

/** 掲載している投稿の編集 */
export function PostSheet({
	video,
	items,
	videos,
	onClose,
}: {
	video: StoreVideo;
	items: readonly VideoMenuItem[];
	videos: Videos;
	onClose: () => void;
}) {
	const t = useT(videoMessages);
	const { send, isBusy } = videos;
	const [menuItemIds, setMenuItemIds] = useState([...video.menuItemIds]);
	const [isRemoving, setIsRemoving] = useState(false);
	const save = async () => {
		if (!(await send("PATCH", `/videos/${video.id}`, { menuItemIds })).ok) return;
		showToast({ message: t("saved") });
		onClose();
	};
	const remove = async () => {
		setIsRemoving(false);
		if (!(await send("DELETE", `/videos/${video.id}`)).ok) return;
		showToast({ message: t("removed") });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("editTitle")}
			footer={
				<>
					<Button variant="quiet" className="mr-auto text-danger" onClick={() => setIsRemoving(true)}>
						{t("remove")}
					</Button>
					<Button variant="primary" isBusy={isBusy} onClick={() => void save()}>
						{t("save")}
					</Button>
				</>
			}>
			<FormStack>
				<Head post={video} />
				{video.playback === "not_playable" && (
					<Notice tone="warn" title={t("notPlayable")}>
						{t("notPlayableBody")}
					</Notice>
				)}
				<ItemPicker items={items} value={menuItemIds} onChange={setMenuItemIds} />
			</FormStack>
			<ConfirmDialog
				isOpen={isRemoving}
				onClose={() => setIsRemoving(false)}
				onConfirm={() => void remove()}
				title={t("removeTitle")}
				body={t("removeBody")}
				confirmLabel={t("remove")}
			/>
		</Sheet>
	);
}

/** お客様の投稿を、選択した料理に付ける */
export function GuestPostSheet({
	post,
	items,
	videos,
	onClose,
}: {
	post: GuestPost;
	items: readonly VideoMenuItem[];
	videos: Videos;
	onClose: () => void;
}) {
	const t = useT(videoMessages);
	const [menuItemIds, setMenuItemIds] = useState<string[]>([]);
	const add = async () => {
		for (const itemId of menuItemIds)
			if (!(await videos.send("PUT", `/menu-items/${itemId}/posts/${post.id}`)).ok) return;
		showToast({ message: t("added") });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("guestTitle")}
			footer={
				<Button
					variant="primary"
					isBusy={videos.isBusy}
					disabledReason={menuItemIds.length === 0 ? t("menuItems") : null}
					onClick={() => void add()}>
					{t("guestShow")}
				</Button>
			}>
			<FormStack>
				<Head post={post} />
				<ItemPicker items={items} value={menuItemIds} onChange={setMenuItemIds} />
			</FormStack>
		</Sheet>
	);
}
