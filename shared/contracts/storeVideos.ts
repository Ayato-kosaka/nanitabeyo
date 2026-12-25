/**
 * #2197 店舗ページに掲載する動画・投稿（店舗向け）の入出力。
 *
 * 【設計】
 * - 投稿の取り込みは、一般向けの «SNS から取り込む» と同じ処理を使う。同じ投稿をお客様と店舗の両方が
 *   取り込んでも 1 件のまま、どちらの画面にも表示する。
 * - «公式» は、投稿したアカウントが «店舗のものだと確認できたアカウント» と一致したときだけサーバーが付ける。
 *   確認は、店舗がそのアカウントの投稿に確認用コードを書けることで行う。名乗るだけで付くと、
 *   有名な投稿者の投稿を店舗の公式として表示できてしまう。
 * - 掲載を取りやめても投稿そのものは消えない。店舗ページへの掲載と、店舗が行った料理との関連付けだけを解除する。
 * - #2246 料理と関連付けられるのは、料理の種類が同じ投稿だけ（CATEGORY_MISMATCH）。投稿者が料理を選択した投稿は、
 *   投稿者の選択を優先する（LINKED_BY_AUTHOR）。
 */
import { z } from "zod";
import { idSchema, pageInput, textSchema, type Page } from "./common";

export const SOCIAL_PLATFORMS = ["instagram", "tiktok", "youtube", "x", "facebook"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];
/** 投稿を読めて、店舗のものだと確認できる SNS。ほかの SNS は、店舗ページにリンクだけを表示する */
export const CONFIRMABLE_PLATFORMS = ["instagram", "tiktok", "youtube"] as const satisfies readonly SocialPlatform[];
export type SocialAccount = {
	id: string;
	platform: SocialPlatform;
	handle: string;
	url: string;
	isConfirmed: boolean;
	/** 確認に使うコード。確認済みか、確認できない SNS なら null */
	confirmCode: string | null;
};
export const MAX_SOCIAL_ACCOUNTS = 10;
export const MAX_STORE_VIDEOS = 60;
/** 上に固定できる数（DB の制約と同じ） */
export const MAX_PINNED_VIDEOS = 10;

export type VideoPlayback = "playable" | "not_playable" | "unknown";
export type VideoMenuItem = { id: string; name: string; sectionName: string | null; dishCategoryId: string | null };
export type StoreVideo = {
	/** dish_media の ID */
	id: string;
	/** null は、なに食べよに直接投稿されたもの */
	provider: "instagram" | "tiktok" | "youtube" | null;
	url: string | null;
	thumbnailUrl: string | null;
	/** 料理の種類 */
	dishName: string | null;
	dishCategoryId: string;
	isOfficial: boolean;
	/** 店舗ページに掲載しているか */
	isPublished: boolean;
	isPinned: boolean;
	/** not_playable の投稿は、isPublished でもお客様に表示しない */
	playback: VideoPlayback;
	menuItemIds: readonly string[];
	addedMs: number;
};
/** `GET videos` */
export type VideoList = {
	videos: readonly StoreVideo[];
	accounts: readonly SocialAccount[];
	/** 関連付けられる料理（削除した料理は除く） */
	menuItems: readonly VideoMenuItem[];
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
	isOfficial: boolean;
	/** 投稿先に問い合わせて、内容を確認できたか。できなくても登録はできる */
	isConfirmed: boolean;
	dishCategory: { id: string; name: string } | null;
	/** 投稿の文に名前が含まれる料理。候補の表示に使い、店舗が選択するまで関連付けない */
	suggestedItemIds: readonly string[];
	/** 店舗ページに掲載済みの投稿 */
	isAdded: boolean;
};
/** `POST videos`。url は SNS の投稿、dishMediaId は «お客様の投稿» から選んだもの */
export const addVideoInput = z.union([
	z.object({
		url: urlSchema,
		menuItemIds: itemIdsSchema.default([]),
		/** 料理を選択しない場合だけ必要 */
		dishCategoryId: z.string().min(1).max(64).optional(),
	}),
	z.object({ dishMediaId: idSchema, menuItemIds: itemIdsSchema.default([]) }),
]);
export type AddVideoInput = z.input<typeof addVideoInput>;
/** `PATCH videos/:videoId` */
export const updateVideoInput = z
	.object({ isPublished: z.boolean(), isPinned: z.boolean(), menuItemIds: itemIdsSchema })
	.partial();
export type UpdateVideoInput = z.input<typeof updateVideoInput>;

/** `GET videos/guest-posts`。この店舗の料理に付いた、店舗ページに掲載していない投稿 */
export const guestPostsInput = pageInput;
export type GuestPost = Pick<
	StoreVideo,
	"id" | "provider" | "url" | "thumbnailUrl" | "dishName" | "dishCategoryId" | "playback" | "addedMs"
>;
export type GuestPostPage = Page<GuestPost>;

const HANDLE = /^[\p{L}\p{N}._-]{1,100}$/u;
/** `POST social-accounts`。`@名前` でもプロフィールの URL でもよい（読み取りは `parseSocialAccount`） */
export const addAccountInput = z.object({ platform: z.enum(SOCIAL_PLATFORMS), account: textSchema(300) });
export type AddAccountInput = z.input<typeof addAccountInput>;

/** `POST social-accounts/:accountId/confirm`。確認用コードを書いた投稿の URL */
export const confirmAccountInput = z.object({ url: urlSchema });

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
/** 投稿者のプロフィール URL が、登録したアカウントと同じか */
export function isSameAccount(account: Pick<SocialAccount, "platform" | "handle">, authorUrl: string | null): boolean {
	const author = authorUrl ? parseSocialAccount(account.platform, authorUrl) : null;
	return author !== null && author.handle.toLowerCase() === account.handle.toLowerCase();
}
