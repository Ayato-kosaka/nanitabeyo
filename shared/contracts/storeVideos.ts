/**
 * #2197 / #2377 店舗が追加する SNS の投稿と、店舗の SNS のアカウント（店舗向け）の入出力。
 *
 * 【設計】
 * - 投稿の行は、一般向けの «SNS から取り込む» と共有する。同じ投稿をお客様と店舗の両方が登録しても 1 件のままである。
 * - 登録できるのは、店舗マスターの現在の運営者（認証済みの店舗）だけ。運営者ではない間（認証の前、解約・交代の後）の
 *   登録は拒否せず、店舗の下書きに保存する。認証・再開のときに登録する。登録できない投稿は下書きに残し、理由を返す。
 * - 店舗が外した投稿は、お客様が使っていれば（食べたいに保存、口コミ）お客様の投稿として残り、ほかは表示されなくなる。
 * - #2246 料理と関連付けられるのは、料理の種類が同じ投稿だけ（CATEGORY_MISMATCH）。投稿者が料理を選択した投稿は、
 *   投稿者の選択を優先する（LINKED_BY_AUTHOR）。前の運営者の料理と、削除した料理の選択は、優先しない。
 */
import { z } from "zod";
import { isStorableText } from "../domain/storableText";
import { idSchema, pageInput, textSchema, type Page } from "./common";

export const SOCIAL_PLATFORMS = ["instagram", "tiktok", "youtube", "x", "facebook"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];
export type SocialAccount = {
	platform: SocialPlatform;
	/** アカウント名。読み取れない URL の場合は、URL */
	handle: string;
	url: string;
};
export const MAX_SOCIAL_ACCOUNTS = 10;
export const MAX_STORE_VIDEOS = 60;

export type VideoPlayback = "playable" | "not_playable" | "unknown";
export type VideoMenuItem = { id: string; name: string; sectionName: string | null; dishCategoryId: string | null };
/** お客様の投稿と、店舗が追加した投稿に共通の情報 */
export type GuestPost = {
	/** dish_media の ID */
	id: string;
	/** null は、なに食べよに直接投稿されたもの */
	provider: "instagram" | "tiktok" | "youtube" | null;
	url: string | null;
	thumbnailUrl: string | null;
	/** 料理の種類 */
	dishName: string | null;
	dishCategoryId: string;
	/** not_playable の投稿は、お客様に表示しない */
	playback: VideoPlayback;
	addedMs: number;
};
/**
 * 下書きの投稿を登録していない理由。
 * pending: 認証が完了すると登録する／item_deleted: 選択した料理を削除した／
 * no_category: 料理の種類が空欄、または廃止された／stopped: 運営が掲載を停止した／
 * by_author: 投稿者が、この店舗の別の料理を選択している
 */
export const VIDEO_DRAFT_REASONS = ["pending", "item_deleted", "no_category", "stopped", "by_author"] as const;
export type VideoDraftReason = (typeof VIDEO_DRAFT_REASONS)[number];
/** 店舗が追加した投稿と、店舗が料理を付けたお客様の投稿 */
export type StoreVideo = Omit<GuestPost, "dishCategoryId" | "addedMs"> & {
	/** 下書きの投稿で、料理の種類が決まっていない場合は null */
	dishCategoryId: string | null;
	menuItemIds: readonly string[];
	/** 登録済みの投稿は null。下書きの投稿は、お客様に表示しない */
	draftReason: VideoDraftReason | null;
	/**
	 * お客様が先に登録した投稿。店舗は、料理との関連付け（`PUT`・`DELETE menu-items/:itemId/posts/:postId`）だけを変更できる。
	 * `PATCH`・`DELETE videos/:videoId` の対象にしない
	 */
	isGuestPost: boolean;
};
/** `GET videos` */
export type VideoList = {
	videos: readonly StoreVideo[];
	/** 関連付けられる料理（削除した料理は除く） */
	menuItems: readonly VideoMenuItem[];
	/** 認証済みの店舗か */
	canPublish: boolean;
	isLinked: boolean;
};

const urlSchema = z.string().trim().min(1).max(4096);
const itemIdsSchema = z
	.array(idSchema)
	.max(50)
	.transform((ids) => [...new Set(ids)]);
/** `POST videos/preview`。保存する前に、投稿の内容を表示する */
export const previewVideoInput = z.object({ url: urlSchema });
export type VideoPreview = {
	provider: "instagram" | "tiktok" | "youtube";
	url: string;
	title: string | null;
	authorName: string | null;
	thumbnailUrl: string | null;
	playback: VideoPlayback;
	/** 投稿先に問い合わせて、内容を確認できたか。できなくても登録はできる */
	isConfirmed: boolean;
	dishCategory: { id: string; name: string } | null;
	/** 投稿の文に名前が含まれる料理。候補の表示に使い、店舗が選択するまで関連付けない */
	suggestedItemIds: readonly string[];
	/** 店舗が追加済みの投稿（下書きを含む） */
	isAdded: boolean;
};
/** `POST videos`。お客様の投稿との関連付けは `PUT menu-items/:itemId/posts/:postId` */
export const addVideoInput = z.object({
	url: urlSchema,
	menuItemIds: itemIdsSchema.default([]),
	/** 料理を選択しない場合だけ必要 */
	dishCategoryId: z.string().min(1).max(64).refine(isStorableText, "not_storable").optional(),
});
export type AddVideoInput = z.input<typeof addVideoInput>;
/**
 * `PATCH videos/:videoId`。関連付ける料理を入れ替える。返り値は、変更後の投稿。
 * どの料理からも外れて、店舗が追加した投稿ではなくなった場合は null
 */
export const updateVideoInput = z.object({ menuItemIds: itemIdsSchema });
export type UpdateVideoInput = z.input<typeof updateVideoInput>;

/** `GET videos/guest-posts`。この店舗の料理に付いた、お客様の投稿 */
export const guestPostsInput = pageInput;
export type GuestPostPage = Page<GuestPost>;

const HANDLE = /^[\p{L}\p{N}._-]{1,100}$/u;
/** `GET social-accounts`。基本情報の画面で扱うため、権限は店舗情報の変更（store_profile:write）とする */
export type SocialAccountList = { accounts: readonly SocialAccount[] };
/** `POST social-accounts`。`@名前` でもプロフィールの URL でもよい（読み取りは `parseSocialAccount`） */
export const addAccountInput = z.object({ platform: z.enum(SOCIAL_PLATFORMS), account: textSchema(300) });
export type AddAccountInput = z.input<typeof addAccountInput>;

/** `DELETE social-accounts`。`url` は一覧で返した値 */
export const removeAccountInput = z.object({ platform: z.enum(SOCIAL_PLATFORMS), url: textSchema(2048) });

const PROFILE: Readonly<Record<SocialPlatform, { hosts: readonly string[]; url: (handle: string) => string }>> = {
	instagram: { hosts: ["instagram.com"], url: (handle) => `https://www.instagram.com/${handle}/` },
	tiktok: { hosts: ["tiktok.com"], url: (handle) => `https://www.tiktok.com/@${handle}` },
	youtube: { hosts: ["youtube.com"], url: (handle) => `https://www.youtube.com/@${handle}` },
	x: { hosts: ["x.com", "twitter.com"], url: (handle) => `https://x.com/${handle}` },
	facebook: { hosts: ["facebook.com"], url: (handle) => `https://www.facebook.com/${handle}` },
};
/** YouTube の `/channel/UC…` は名前を持たない。ID のまま扱う */
const CHANNEL = /^UC[\w-]{22}$/;
const NOT_A_PROFILE = new Set(["p", "reel", "reels", "watch", "shorts", "video", "share", "explore", "channel", "c"]);

/** 入力したアカウント名か URL を、名前とプロフィールの URL にそろえる。読めなければ null */
export function parseSocialAccount(platform: SocialPlatform, input: string): { handle: string; url: string } | null {
	const profile = PROFILE[platform];
	const make = (handle: string) => {
		if (!HANDLE.test(handle)) return null;
		const isChannel = platform === "youtube" && CHANNEL.test(handle);
		return { handle, url: isChannel ? `https://www.youtube.com/channel/${handle}` : profile.url(handle) };
	};
	const text = input.trim();
	if (!/[/]/.test(text)) return make(text.replace(/^[@＠]/, ""));
	let host: string;
	let path: string[];
	try {
		const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
		host = url.hostname.toLowerCase().replace(/^(www|m|mobile)\./, "");
		// 途中で切れた %xx は例外になる
		path = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
	} catch {
		return null;
	}
	if (!profile.hosts.includes(host)) return null;
	const [first = "", second = ""] = path;
	if (first === "channel" && CHANNEL.test(second)) return make(second);
	return NOT_A_PROFILE.has(first) ? null : make(first.replace(/^@/, ""));
}
/** プロフィールの URL が、このアカウントのものか。大文字と小文字は区別しない */
export function isSameAccount(account: Pick<SocialAccount, "platform" | "handle">, url: string | null): boolean {
	const other = url ? parseSocialAccount(account.platform, url) : null;
	return other !== null && other.handle.toLowerCase() === account.handle.toLowerCase();
}
