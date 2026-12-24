import type { GuestPost, StoreVideo, VideoMenuItem } from "@shared/contracts/storeVideos";
import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, ConfirmDialog, FormStack, Notice, Sheet, showToast, Switch } from "../../ui";
import { ItemPicker } from "./ItemPicker";
import { videoMessages } from "./messages";
import { PostPicture } from "./PostTile";
import type { Videos } from "./useVideos";

function Head({ post }: { post: GuestPost }) {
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
	const [draft, setDraft] = useState({
		isPublished: video.isPublished,
		isPinned: video.isPinned,
		menuItemIds: [...video.menuItemIds],
	});
	const [isRemoving, setIsRemoving] = useState(false);
	const save = async () => {
		if (!(await send("PATCH", `/videos/${video.id}`, draft)).ok) return;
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
				<div className="divide-y divide-line border-y border-line">
					<Switch
						label={t("published")}
						description={t("publishedBody")}
						checked={draft.isPublished}
						onChange={(isPublished) => setDraft({ ...draft, isPublished })}
					/>
					<Switch
						label={t("pin")}
						description={t("pinBody")}
						checked={draft.isPinned}
						onChange={(isPinned) => setDraft({ ...draft, isPinned })}
					/>
				</div>
				<ItemPicker
					items={items}
					value={draft.menuItemIds}
					onChange={(menuItemIds) => setDraft({ ...draft, menuItemIds })}
				/>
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

/** お客様の投稿を、店舗ページに載せる */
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
		if (!(await videos.send("POST", "/videos", { dishMediaId: post.id, menuItemIds })).ok) return;
		showToast({ message: t("added") });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("guestTitle")}
			footer={
				<Button variant="primary" isBusy={videos.isBusy} onClick={() => void add()}>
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
