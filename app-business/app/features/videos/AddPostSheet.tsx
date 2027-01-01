import type { DishCategoryChoice } from "@shared/contracts/menus";
import type { StoreVideo, VideoMenuItem, VideoPreview } from "@shared/contracts/storeVideos";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { isApiError } from "../../lib/api";
import { Badge, Button, Field, FormStack, Input, Notice, Sheet, showToast } from "../../ui";
import { CategoryField } from "../menus/CategoryField";
import { ItemPicker } from "./ItemPicker";
import { videoMessages } from "./messages";
import { PostPicture } from "./PostTile";
import { usePostPreview } from "./usePostPreview";
import type { Videos } from "./useVideos";

/** 追加の結果。お客様が先に登録した投稿は、お客様の投稿のまま変わらない（API の動作） */
const addedText = ({ draftReason, menuItemIds }: StoreVideo, isListed: boolean) => {
	if (draftReason) return draftReason === "pending" ? "addedDraft" : "addedHeld";
	if (isListed) return "added";
	return menuItemIds.length > 0 ? "addedGuestItems" : "addedGuest";
};

/** URL → 内容の確認 → 料理の関連付け → 追加 */
export function AddPostSheet({
	items,
	videos,
	onClose,
}: {
	items: readonly VideoMenuItem[];
	videos: Videos;
	onClose: () => void;
}) {
	const t = useT(videoMessages);
	const [url, setUrl] = useState("");
	const [preview, setPreview] = useState<VideoPreview | null>(null);
	const [itemIds, setItemIds] = useState<string[]>([]);
	const [category, setCategory] = useState<DishCategoryChoice | null>(null);
	const [isCategoryMissing, setIsCategoryMissing] = useState(false);
	const { send } = videos;
	const post = usePostPreview();
	const isBusy = videos.isBusy || post.isBusy;
	// 投稿は料理の種類ごとに保存する。選択した料理に種類が設定されていれば、それを使う
	const isCategoryKnown = items.some((item) => itemIds.includes(item.id) && item.dishCategoryId !== null);
	const check = async () => {
		const found = await post.check(url);
		if (!found) return;
		setPreview(found);
		setItemIds([...found.suggestedItemIds]);
		setCategory(found.dishCategory);
	};
	const publish = async () => {
		if (!isCategoryKnown && !category) return setIsCategoryMissing(true);
		const body = { url: url.trim(), menuItemIds: itemIds, ...(category && { dishCategoryId: category.id }) };
		const result = await send<StoreVideo>("POST", "/videos", body, ["VIDEO_NOT_SUPPORTED"]);
		if (!result.ok) {
			if (!isApiError(result.error) || result.error.code !== "VIDEO_NOT_SUPPORTED") return;
			// 運営が掲載を停止した投稿は、確認の時点では分からず、追加したときに断られる
			post.refuse(result.error);
			return setPreview(null);
		}
		showToast({ message: t(addedText(result.data, videos.isListed(result.data.id))) });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("addTitle")}
			footer={
				preview ? (
					<Button variant="primary" isBusy={isBusy} onClick={() => void publish()}>
						{t("publish")}
					</Button>
				) : (
					<Button variant="primary" isBusy={isBusy} onClick={() => void check()}>
						{t("check")}
					</Button>
				)
			}>
			<FormStack>
				{!preview ? (
					<>
						<Field label={t("url")} hint={t("urlHint")} error={post.error}>
							<Input
								type="url"
								inputMode="url"
								autoComplete="off"
								value={url}
								placeholder={t("urlPlaceholder")}
								onChange={(event) => setUrl(event.target.value)}
								onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && void check()}
							/>
						</Field>
						{isBusy && (
							<p role="status" className="text-body text-ink-3">
								{t("checking")}
							</p>
						)}
						<p className="text-note text-ink-3">{t("rights")}</p>
					</>
				) : (
					<>
						<div className="flex gap-3">
							<PostPicture post={preview} className="aspect-4/5 w-24 shrink-0" />
							<div className="flex min-w-0 flex-1 flex-col items-start gap-1">
								<span className="flex flex-wrap gap-1.5">
									<Badge>{t(`provider_${preview.provider}`)}</Badge>
								</span>
								{preview.title && <p className="line-clamp-3 text-body [overflow-wrap:anywhere]">{preview.title}</p>}
								{preview.authorName && (
									<p className="text-note [overflow-wrap:anywhere] text-ink-3">
										{t("author", { name: preview.authorName })}
									</p>
								)}
								<Button
									variant="quiet"
									className="-ml-4"
									onClick={() => {
										setPreview(null);
										setIsCategoryMissing(false);
									}}>
									{t("change")}
								</Button>
							</div>
						</div>
						{preview.playback === "not_playable" && (
							<Notice tone="warn" title={t("notPlayable")}>
								{t("notPlayableBody")}
							</Notice>
						)}
						{preview.isAdded && <Notice>{t("alreadyAdded")}</Notice>}
						{!preview.isConfirmed && <Notice tone="warn">{t("unconfirmed")}</Notice>}
						{preview.suggestedItemIds.length > 0 && <p className="text-note text-ink-2">{t("suggested")}</p>}
						<ItemPicker
							items={items}
							value={itemIds}
							onChange={(ids) => {
								setItemIds(ids);
								setIsCategoryMissing(false);
							}}
						/>
						{!isCategoryKnown && (
							<CategoryField
								value={category}
								error={isCategoryMissing ? t("needCategory") : null}
								onChange={(next) => {
									setCategory(next);
									setIsCategoryMissing(false);
								}}
							/>
						)}
					</>
				)}
			</FormStack>
		</Sheet>
	);
}
