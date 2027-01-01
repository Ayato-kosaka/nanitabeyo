import type { DishCategoryChoice } from "@shared/contracts/menus";
import type { GuestPost, StoreVideo, VideoMenuItem } from "@shared/contracts/storeVideos";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, ConfirmDialog, FormStack, Sheet, showToast } from "../../ui";
import { CategoryField } from "../menus/CategoryField";
import { ItemPicker } from "./ItemPicker";
import { videoMessages } from "./messages";
import { OriginalLink, PostPicture } from "./PostTile";
import type { HiddenReason } from "./status";
import type { Videos } from "./useVideos";

function Head({ post }: { post: Pick<GuestPost, "thumbnailUrl" | "provider" | "dishName" | "url"> }) {
	return (
		<div className="flex gap-3">
			<PostPicture post={post} className="aspect-4/5 w-24 shrink-0" />
			<div className="flex min-w-0 flex-col items-start gap-1">
				{post.dishName && <p className="text-body font-semibold">{post.dishName}</p>}
				<OriginalLink post={post} />
			</div>
		</div>
	);
}

type Props = {
	video: StoreVideo;
	items: readonly VideoMenuItem[];
	videos: Videos;
	onClose: () => void;
};

/**
 * 店舗が追加した投稿の編集。
 *
 * 【設計】料理に関連付けた投稿を、すべての料理から外すと、店舗が追加した投稿ではなくなる（API の動作）。
 * 保存の結果が削除と同じになるため、先に結果を示して確認する。
 */
export function PostSheet({ video, items, videos, onClose }: Props) {
	const t = useT(videoMessages);
	const { send, isBusy } = videos;
	const [menuItemIds, setMenuItemIds] = useState([...video.menuItemIds]);
	const [asking, setAsking] = useState<"remove" | "removeAll" | null>(null);
	const save = async () => {
		setAsking(null);
		const result = await send<StoreVideo | null>("PATCH", `/videos/${video.id}`, { menuItemIds });
		if (!result.ok) return;
		showToast({ message: t(result.data === null ? "removed" : "saved") });
		onClose();
	};
	const remove = async () => {
		setAsking(null);
		if (!(await send("DELETE", `/videos/${video.id}`)).ok) return;
		showToast({ message: t("removed") });
		onClose();
	};
	const removesAll = video.menuItemIds.length > 0 && menuItemIds.length === 0;
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("editTitle")}
			footer={
				<>
					<Button variant="quiet" className="mr-auto text-danger!" onClick={() => setAsking("remove")}>
						{t("remove")}
					</Button>
					<Button variant="primary" isBusy={isBusy} onClick={() => (removesAll ? setAsking("removeAll") : void save())}>
						{t("save")}
					</Button>
				</>
			}>
			<FormStack>
				<Head post={video} />
				<ItemPicker items={items} value={menuItemIds} categoryName={video.dishName} onChange={setMenuItemIds} />
			</FormStack>
			<ConfirmDialog
				isOpen={asking === "remove"}
				onClose={() => setAsking(null)}
				onConfirm={() => void remove()}
				title={t("removeTitle")}
				body={t(video.draftReason ? "removeBodyHeld" : "removeBody")}
				confirmLabel={t("remove")}
			/>
			<ConfirmDialog
				isOpen={asking === "removeAll"}
				onClose={() => setAsking(null)}
				onConfirm={() => void save()}
				title={t("removeAllTitle")}
				body={t(video.draftReason ? "removeBodyHeld" : "removeAllBody")}
				confirmLabel={t("removeAll")}
			/>
		</Sheet>
	);
}

/**
 * 関連付ける料理が無くなった投稿の登録し直し。
 *
 * 【設計】料理を選択した場合は、下書きを変更する（PATCH）。変更すると、その料理の種類で登録する。
 * 料理の種類だけを選択した場合は、同じ投稿をその種類で追加し、残った下書きを削除する（下書きの変更では、種類を指定できない）。
 * 料理を選択していた下書きには、この方法を使わない。下書きの削除で、同じ投稿の登録も外れる場合があるため。
 * 登録できても、非公開の料理を選択した場合などはお客様に表示しない。通知は、一覧と同じ判定（reasonOf）で分ける。
 */
export function RegisterSheet({
	video,
	items,
	videos,
	reasonOf,
	onClose,
}: Props & { reasonOf: (video: StoreVideo) => HiddenReason | null }) {
	const t = useT(videoMessages);
	const { send, isBusy } = videos;
	const [menuItemIds, setMenuItemIds] = useState<string[]>([]);
	const [category, setCategory] = useState<DishCategoryChoice | null>(null);
	const [hasTried, setHasTried] = useState(false);
	const canChooseCategory = video.draftReason === "no_category" && video.menuItemIds.length === 0;
	const register = async () => {
		if (menuItemIds.length === 0 && !category) return setHasTried(true);
		const result =
			menuItemIds.length > 0
				? await send<StoreVideo | null>("PATCH", `/videos/${video.id}`, { menuItemIds })
				: await send<StoreVideo>("POST", "/videos", { url: video.url, menuItemIds, dishCategoryId: category?.id });
		if (!result.ok) return;
		if (menuItemIds.length === 0 && !(await send("DELETE", `/videos/${video.id}`)).ok) return;
		const reason = result.data && reasonOf(result.data);
		showToast({ message: t(!reason ? "registered" : reason === "pending" ? "addedDraft" : "addedHeld") });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("chooseDish")}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void register()}>
					{t("register")}
				</Button>
			}>
			<FormStack>
				<Head post={video} />
				<ItemPicker
					items={items}
					value={menuItemIds}
					error={hasTried ? t(canChooseCategory ? "needItemOrCategory" : "needItem") : null}
					onChange={(ids) => {
						setMenuItemIds(ids);
						setHasTried(false);
					}}
				/>
				{canChooseCategory && menuItemIds.length === 0 && (
					<CategoryField
						value={category}
						error={null}
						onChange={(next) => {
							setCategory(next);
							setHasTried(false);
						}}
					/>
				)}
			</FormStack>
		</Sheet>
	);
}

/**
 * お客様の投稿と、店舗の料理の関連付け。
 *
 * 【設計】お客様の投稿は、店舗からは削除できない。関連付けた後も、行えるのは料理の変更と、関連付けの取り消しだけとする。
 * 取り消した後に再び関連付けられるため、取り消しの前に確認しない。
 */
export function GuestPostSheet({
	post,
	linkedIds,
	items,
	videos,
	onClose,
}: Omit<Props, "video"> & {
	post: Pick<GuestPost, "id" | "provider" | "url" | "thumbnailUrl" | "dishName">;
	/** 店舗が関連付けている料理 */
	linkedIds: readonly string[];
}) {
	const t = useT(videoMessages);
	const { send, isBusy } = videos;
	const [menuItemIds, setMenuItemIds] = useState([...linkedIds]);
	// 保存の途中で linkedIds が変わっても、見出しと操作を変えない
	const [isLinked] = useState(linkedIds.length > 0);
	const save = async (next: readonly string[]) => {
		const added = next.filter((id) => !linkedIds.includes(id));
		const removed = linkedIds.filter((id) => !next.includes(id));
		for (const id of added) if (!(await send("PUT", `/menu-items/${id}/posts/${post.id}`)).ok) return;
		for (const id of removed) if (!(await send("DELETE", `/menu-items/${id}/posts/${post.id}`)).ok) return;
		const name = items.find(({ id }) => id === next[0])?.name ?? "";
		const result = next.length > 1 ? "guestLinkedN" : "guestLinked";
		showToast({
			message: t(next.length === 0 ? "unlinked" : isLinked ? "saved" : result, { name, n: next.length - 1 }),
		});
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t(isLinked ? "linkedEditTitle" : "guestTitle")}
			footer={
				<>
					{isLinked && (
						<Button variant="quiet" className="mr-auto text-danger!" isBusy={isBusy} onClick={() => void save([])}>
							{t("unlink")}
						</Button>
					)}
					<Button
						variant="primary"
						isBusy={isBusy}
						disabledReason={!isLinked && menuItemIds.length === 0 ? t("needItem") : null}
						onClick={() => void save(menuItemIds)}>
						{t(isLinked ? "save" : "guestLink")}
					</Button>
				</>
			}>
			<FormStack>
				<Head post={post} />
				<ItemPicker items={items} value={menuItemIds} categoryName={post.dishName} onChange={setMenuItemIds} />
				<p className="text-note text-ink-3">{t(isLinked ? "linkedNote" : "guestUnlink")}</p>
			</FormStack>
		</Sheet>
	);
}
