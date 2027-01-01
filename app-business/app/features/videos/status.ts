import type { MenuCatalog } from "@shared/contracts/menus";
import type { StoreVideo } from "@shared/contracts/storeVideos";
import { listingOf, servedSlots } from "@shared/domain/menu";

/**
 * 店舗が追加した投稿を、お客様に表示していない理由。表示している場合は null。
 * pending: 店舗の本人確認を待っている／not_playable: 投稿の側で再生できない／dish_hidden: 関連付けた料理を表示していない／
 * ほかは、下書きに残っている理由（StoreVideo の draftReason）
 */
export type HiddenReason = NonNullable<StoreVideo["draftReason"]> | "not_playable" | "dish_hidden";

/**
 * 【設計】料理に関連付けた投稿は、そのいずれかの料理を表示している間だけ、お客様に表示する（API の IS_SHOWN_IF_ADDED_DM と
 * 同じ条件）。メニューを読み込めていない間は、料理による判定を行わない（根拠の無い理由を示さないため）。
 */
export function hiddenReasonOf(
	video: Pick<StoreVideo, "draftReason" | "playback" | "menuItemIds">,
	catalog: Pick<MenuCatalog, "items" | "serviceDate" | "pausedSlots"> | undefined,
): HiddenReason | null {
	if (video.draftReason) return video.draftReason;
	if (video.playback === "not_playable") return "not_playable";
	const items = catalog?.items.filter((item) => video.menuItemIds.includes(item.id)) ?? [];
	const isShown = items.some(
		(item) =>
			listingOf(item, catalog?.serviceDate ?? "") === "listed" &&
			servedSlots(item.servingSlots, catalog?.pausedSlots).length > 0,
	);
	return items.length > 0 && !isShown ? "dish_hidden" : null;
}
