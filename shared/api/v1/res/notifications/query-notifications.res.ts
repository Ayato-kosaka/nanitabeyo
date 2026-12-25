import type { REWARD_NOTICE, RewardNoticeKind } from "../../../../domain/ads/notice";
import type {
	GuestNoticeFacts,
	GuestNoticeKind,
	RESERVATION_NOTICE,
	WAITLIST_NOTICE,
} from "../../../../domain/guestNotice";
import { SupabaseNotifications } from "../../../../converters/convert_notifications";
import { DishMediaEntry } from "../dish-media.response";
import { PaginatedResponse } from "../paginated-response";
import { UserProfile } from "../users.response";

/**
 * 通知レスポンス（SupabaseNotifications から actionType と targetTable を抽出）
 */
export type NotificationResponse = Omit<SupabaseNotifications, "action_type" | "target_table"> & {
	action_type: "like" | "save" | "vote" | GuestNoticeKind | RewardNoticeKind;
	target_table:
		| "dish_media"
		| "dish_reviews"
		| "dish_category_group_vote_sessions"
		| typeof RESERVATION_NOTICE
		| typeof WAITLIST_NOTICE
		| typeof REWARD_NOTICE;
};

/**
 * 通知のアクター（先頭3件のユーザー情報）
 */
export type NotificationActor = Pick<UserProfile, "id" | "display_name" | "avatarUrls">;

/**
 * GRP-04 投票通知タップ時の遷移先解決に使う、投票セッションの最小情報。
 * shareToken は結果画面 `/[locale]/(tabs)/search/dish-category-group-votes/[shareToken]` の
 * route param そのもの。
 */
export type NotificationDishCategoryGroupVoteSession = {
	id: string;
	shareToken: string;
};

/**
 * #2194 予約・空席待ちの通知の中身。日時と人数は «いまの» 予約のもの
 * （変更の前に届いた通知にも、変更後の日時を出す。古い日時を見て来店する人を作らないため）
 */
export type NotificationBooking = GuestNoticeFacts & {
	storeName: string;
	restaurantId: string | null;
};

/**
 * 通知アイテム（アクターとターゲットコンテンツを含む）
 */
export interface NotificationItem {
	notification: NotificationResponse;
	actors: NotificationActor[];
	dishMediaEntries?: DishMediaEntry;
	dishCategoryGroupVoteSession?: NotificationDishCategoryGroupVoteSession;
	/** target_table が予約・空席待ちのとき。予約が削除されていれば無い */
	booking?: NotificationBooking;
}

/**
 * GET /v1/notifications レスポンス
 */
export type QueryNotificationsResponse = PaginatedResponse<NotificationItem>;
