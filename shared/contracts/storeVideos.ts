/**
 * #2197 店のページに載せる動画・投稿（店向け）の入出力。
 *
 * 【設計】
 * - 投稿の取り込みは、一般向けの «SNS から取り込む» と同じ処理を使う。同じ投稿を客と店舗の両方が
 *   取り込んでも 1 件のまま、どちらの画面にも出る。
 * - «公式» は、投稿したアカウントが «店舗のものだと確認できたアカウント» と一致したときだけサーバーが付ける。
 *   確認は、店舗がそのアカウントの投稿に確認用コードを書けることで行う。名乗るだけで付くと、
 *   有名な投稿者の投稿を自分の公式に見せられてしまう。
 * - ここから外しても投稿そのものは消えない。店のページと品への表示だけが止まる。
 */
import { z } from "zod";
import { idSchema, pageInput, textSchema, type Page } from "./common";

export const SOCIAL_PLATFORMS = ["instagram", "tiktok", "youtube", "x", "facebook"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];
/** 投稿を読めて、店舗のものだと確認できる SNS。ほかの SNS は、店のページにリンクだけを出す */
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
/** 上に固定できる数（DB の決まりと同じ） */
export const MAX_PINNED_VIDEOS = 10;

export type VideoPlayback = "playable" | "not_playable" | "unknown";
export type VideoMenuItem = { id: string; name: string; menuName: string; dishCategoryId: string | null };
export type StoreVideo = {
	/** dish_media の ID */
	id: string;
	/** null は、なに食べよに直接投稿されたもの */
	provider: "instagram" | "tiktok" | "youtube" | null;
	url: string | null;
	thumbnailUrl: string | null;
	/** 料理の種類 */
	dishName: string | null;
	isOfficial: boolean;
	/** 店のページに出しているか */
	isPublished: boolean;
	isPinned: boolean;
	/** not_playable の投稿は、isPublished でも客には出さない */
	playback: VideoPlayback;
	menuItemIds: readonly string[];
	addedMs: number;
};
/** `GET videos` */
export type VideoList = {
	videos: readonly StoreVideo[];
	accounts: readonly SocialAccount[];
	/** 関連付けられる品目（消した品・消したメニューは除く） */
	menuItems: readonly VideoMenuItem[];
	canPublish: boolean;
	isLinked: boolean;
};

const urlSchema = z.string().trim().min(1).max(4096);
const itemIdsSchema = z
	.array(idSchema)
	.max(50)
	.transform((ids) => [...new Set(ids)]);
/** `POST videos/preview`。保存する前に、何の投稿かを見せる */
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
	/** 投稿の文に名前が出てくる品目 */
	suggestedItemIds: readonly string[];
	/** もう店のページに載せている投稿 */
	isAdded: boolean;
};
/** `POST videos`。url は SNS の投稿、dishMediaId は «お客様の投稿» から選んだもの */
export const addVideoInput = z.union([
	z.object({
		url: urlSchema,
		menuItemIds: itemIdsSchema.default([]),
		/** 品目を選ばないときだけ要る */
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

/** `GET videos/guest-posts`。この店の料理に付いた、まだ店のページに載せていない投稿 */
export const guestPostsInput = pageInput;
export type GuestPost = Pick<
	StoreVideo,
	"id" | "provider" | "url" | "thumbnailUrl" | "dishName" | "playback" | "addedMs"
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
