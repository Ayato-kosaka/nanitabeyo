import type { DishCategoryChoice } from "@shared/contracts/menus";
import type { StoreVideo, VideoMenuItem, VideoPreview } from "@shared/contracts/storeVideos";
import { useState } from "react";
import { isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { Badge, Button, Field, FormStack, Input, Notice, Sheet, showToast } from "../../ui";
import { CategoryField } from "../menus/CategoryField";
import { failureText } from "../photos/failure";
import { failureMessages } from "../photos/messages";
import { ItemPicker } from "./ItemPicker";
import { videoMessages } from "./messages";
import { PostPicture } from "./PostTile";
import type { Videos } from "./useVideos";

/** URL → 内容の確認 → 品目の関連付け → 掲載 */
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
	const failure = useT(failureMessages);
	const [url, setUrl] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [preview, setPreview] = useState<VideoPreview | null>(null);
	const [itemIds, setItemIds] = useState<string[]>([]);
	const [category, setCategory] = useState<DishCategoryChoice | null>(null);
	const [isCategoryMissing, setIsCategoryMissing] = useState(false);
	const { send, isBusy } = videos;
	// 投稿は料理の種類ごとに保存する。選択した品目に種類が設定されていれば、それを使う
	const isCategoryKnown = items.some((item) => itemIds.includes(item.id) && item.dishCategoryId !== null);
	const refusal = (cause: unknown) => {
		const code = isApiError(cause) ? cause.code : null;
		const reason = isApiError(cause) ? (cause.details as { reason?: string } | null)?.reason : null;
		if (reason === "youtube_not_shorts") return t("notShorts");
		return code === "VIDEO_NOT_SUPPORTED" || code === "VALIDATION_FAILED"
			? t("unsupported")
			: code === "VIDEO_UNAVAILABLE"
				? t("unavailable")
				: failureText(cause, failure);
	};
	const check = async () => {
		setError(null);
		if (url.trim() === "") return setError(t("unsupported"));
		const result = await send<VideoPreview>("POST", "/videos/preview", { url: url.trim() }, [
			"VIDEO_NOT_SUPPORTED",
			"VIDEO_UNAVAILABLE",
			"VALIDATION_FAILED",
		]);
		if (!result.ok) return result.error && setError(refusal(result.error));
		setPreview(result.data);
		setItemIds([...result.data.suggestedItemIds]);
		setCategory(result.data.dishCategory);
	};
	const publish = async () => {
		if (!isCategoryKnown && !category) return setIsCategoryMissing(true);
		const result = await send<StoreVideo>("POST", "/videos", {
			url: url.trim(),
			menuItemIds: itemIds,
			...(category && { dishCategoryId: category.id }),
		});
		if (!result.ok) return;
		showToast({ message: t("added") });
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
						<Field label={t("url")} hint={t("urlHint")} error={error}>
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
									{preview.isOfficial && <Badge tone="ok">{t("official")}</Badge>}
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
						{preview.isOfficial && <p className="text-note text-ink-3">{t("isOfficial")}</p>}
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
							<div>
								<CategoryField
									value={category}
									onChange={(next) => {
										setCategory(next);
										setIsCategoryMissing(false);
									}}
								/>
								{isCategoryMissing && (
									<p role="alert" className="pt-1.5 text-note font-semibold text-danger">
										{t("needCategory")}
									</p>
								)}
							</div>
						)}
					</>
				)}
			</FormStack>
		</Sheet>
	);
}
