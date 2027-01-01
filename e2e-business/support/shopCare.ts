import type { Page, Route } from "@playwright/test";
import type { StorePage } from "@shared/contracts/stores";
import type { AddVideoInput, GuestPost, SocialAccount, StoreVideo, VideoList } from "@shared/contracts/storeVideos";
import type { StoreReport, StoreReportList, Voice, VoiceComment } from "@shared/contracts/voices";
import { categoryOf, idOf, openDishes, type FakeDishes } from "./dishes";
import { shopData } from "./shop";
import { STORE_ID } from "./store";
import { pageOf } from "./storePage";
import { TODAY } from "./test";

/**
 * #2379 投稿・SNS のアカウント・口コミ・修正依頼の API の代わり。`openStore` の後に重ねる。
 * 書き込んだ結果が画面に出ることを確認するため、状態を保持する。条件の判定（誰の投稿として残るかなど）は、api の結合テストが見ている。
 */
const NOW_MS = Date.parse(`${TODAY}T19:10:00+09:00`);
const DAY_MS = 86_400_000;

/** 刺身の盛り合わせ・本日の焼き魚・焼き鳥の盛り合わせ（非公開）・鯛の土鍋ご飯（種類が未設定） */
export const DISH = { first: idOf(1000), grilled: idOf(1004), hidden: idOf(1005), uncategorized: idOf(1007) };
export const videoOf = (n: number, values: Partial<StoreVideo> = {}): StoreVideo => ({
	id: idOf(40_100 + n),
	provider: "instagram",
	url: `https://www.instagram.com/p/post-${n}/`,
	thumbnailUrl: null,
	dishName: "唐揚げ",
	dishCategoryId: categoryOf("唐揚げ").id,
	playback: "playable",
	menuItemIds: [],
	draftReason: null,
	isGuestPost: false,
	...values,
});
export const guestPostOf = (n: number, values: Partial<GuestPost> = {}): GuestPost => {
	const { menuItemIds: _items, draftReason: _reason, isGuestPost: _isGuest, ...shared } = videoOf(n, { url: null });
	return {
		...shared,
		provider: null,
		dishCategoryId: categoryOf("唐揚げ").id,
		addedMs: NOW_MS - n * DAY_MS,
		...values,
	};
};
export const reviewOf = (n: number, values: Partial<Voice> = {}): Voice => ({
	id: idOf(41_000 + n),
	kind: "review",
	dishName: "唐揚げ",
	authorName: `見本の利用者 ${n}`,
	rating: 4,
	comment: "衣が軽く、最後までおいしかったです。",
	thumbnailUrl: null,
	url: null,
	createdMs: NOW_MS - n * DAY_MS,
	reply: null,
	isFlagged: false,
	...values,
});
export const commentOf = (n: number, values: Partial<VoiceComment> = {}): VoiceComment => ({
	id: idOf(42_000 + n),
	replyToId: null,
	isStore: false,
	authorName: `質問した利用者 ${n}`,
	body: `個室はありますか（${n}）`,
	createdMs: NOW_MS - (10 - n) * 3_600_000,
	isFlagged: false,
	...values,
});
export const reportOf = (n: number, values: Partial<StoreReport> = {}): StoreReport => ({
	id: idOf(43_000 + n),
	field: "opening_hours",
	proposedValue: "日曜日は 21 時に閉店していました",
	currentValue: null,
	answer: null,
	answeredMs: null,
	createdMs: NOW_MS - 2 * DAY_MS,
	answerByMs: NOW_MS + 5 * DAY_MS,
	status: "pending",
	answeredName: null,
	...values,
});

export class FakeCare {
	page: StorePage = { ...pageOf("full"), requests: [] };
	videos: StoreVideo[] = [];
	guestPosts: GuestPost[] = [];
	accounts: SocialAccount[] = [];
	voices: Voice[] = [];
	/** 口コミの ID ごとのコメント。古い順 */
	comments: Record<string, VoiceComment[]> = {};
	/** 2 ページ目のコメント。指定した口コミだけ、続きがあると返す */
	nextComments: Record<string, VoiceComment[]> = {};
	reports: StoreReport[] = [];
	/** お客様が先に登録した投稿の URL。追加しても、お客様の投稿のまま変わらない */
	guestUrls: string[] = [];
	canPublish = true;
	/** 返信を保存したとき、お客様に表示するか */
	isReplyShown = true;
	/** 次の書き込みを断る。鍵は `POST /videos` の形 */
	readonly refuse: Record<string, { status: number; code: string; details?: object }> = {};
	readonly received: { method: string; path: string; body: unknown }[] = [];

	constructor(private readonly dishes: FakeDishes) {}

	async handle(route: Route): Promise<void> {
		const request = route.request();
		const { pathname, search } = new URL(request.url());
		const path = pathname.slice(`/v1/business/stores/${STORE_ID}`.length);
		const key = `${request.method()} ${path}`;
		const body = request.postData() ? (request.postDataJSON() as Record<string, unknown>) : null;
		const isWrite = request.method() !== "GET" && !path.endsWith("/preview");
		if (isWrite) this.received.push({ method: request.method(), path: path + search, body });
		const refused = this.refuse[key];
		if (refused) {
			delete this.refuse[key];
			const { status, code, details = {} } = refused;
			return route.fulfill({ status, json: { success: false, data: null, code, errorCode: code, details } });
		}
		const answer = isWrite ? this.write(request.method(), path, body ?? {}, search) : this.read(path, search);
		if (answer === undefined) return route.fallback();
		if (answer === null) return route.fulfill({ status: 204 });
		return route.fulfill({ json: { success: true, data: answer.data } });
	}

	private read(path: string, search: string): { data: unknown } | undefined {
		const [, reviewId] = path.match(/^\/voices\/review\/([^/]+)\/comments$/) ?? [];
		if (reviewId) {
			const isNext = new URLSearchParams(search).has("cursor");
			const rows = (isNext ? this.nextComments : this.comments)[reviewId] ?? [];
			return { data: { items: rows, nextCursor: !isNext && this.nextComments[reviewId] ? "next" : null } };
		}
		switch (path) {
			case "/page":
				return { data: this.page };
			case "/social-accounts":
				return { data: { accounts: this.accounts } };
			case "/videos":
				return {
					data: {
						videos: this.videos,
						menuItems: this.dishes.catalog.items.map(({ id, name, dishCategory }) => ({
							id,
							name,
							sectionName: null,
							dishCategoryId: dishCategory?.id ?? null,
						})),
						canPublish: this.canPublish,
						isLinked: true,
					} satisfies VideoList,
				};
			case "/videos/guest-posts":
				return { data: { items: this.guestPosts, nextCursor: null } };
			case "/voices":
				return { data: { items: this.voices, nextCursor: null } };
			case "/voices/summary":
				return {
					data: {
						...(shopData("many", path) as object),
						canPublish: this.canPublish,
						openReportCount: this.reports.filter(({ answer, status }) => !answer && status === "pending").length,
					},
				};
			case "/voices/reports":
				return { data: { reports: this.reports } satisfies StoreReportList };
		}
		return undefined;
	}

	/** null は本文の無い成功 */
	private write(
		method: string,
		path: string,
		body: Record<string, unknown>,
		search: string,
	): { data: unknown } | null | undefined {
		const [, videoId] = path.match(/^\/videos\/([^/]+)$/) ?? [];
		const [, reviewId] = path.match(/^\/voices\/review\/([^/]+)\/reply$/) ?? [];
		const [, commentId] = path.match(/^\/voices\/comment\/([^/]+)\/replies$/) ?? [];
		const [, removedId] = path.match(/^\/voices\/comment\/([^/]+)$/) ?? [];
		const [, reportId] = path.match(/^\/voices\/reports\/([^/]+)\/answer$/) ?? [];
		const [, itemId, postId] = path.match(/^\/menu-items\/([^/]+)\/posts\/([^/]+)$/) ?? [];
		const [, flaggedId] = path.match(/^\/voices\/(?:review|post|comment)\/([^/]+)\/flag$/) ?? [];
		if (path === "/page/visibility") {
			const isPublished = body.isPublished === true;
			this.page = { ...this.page, isPublished, isPublic: isPublished };
			return null;
		}
		if (method === "POST" && path === "/videos") {
			const { url, menuItemIds = [], dishCategoryId = null } = body as AddVideoInput;
			const draftReason = this.canPublish ? null : "pending";
			const isGuestPost = this.guestUrls.includes(url);
			const video = videoOf(900 + this.videos.length, { url, menuItemIds, dishCategoryId, draftReason, isGuestPost });
			if (!isGuestPost || menuItemIds.length > 0) this.videos = [video, ...this.videos];
			return { data: video };
		}
		if (videoId && method === "PATCH") {
			const menuItemIds = body.menuItemIds as string[];
			const before = this.videos.find(({ id }) => id === videoId)!;
			if (menuItemIds.length === 0 && before.menuItemIds.length > 0) {
				this.videos = this.videos.filter((video) => video !== before);
				return { data: null };
			}
			const after = { ...before, menuItemIds, draftReason: this.canPublish ? null : ("pending" as const) };
			this.videos = this.videos.map((video) => (video === before ? after : video));
			return { data: after };
		}
		if (videoId && method === "DELETE") {
			this.videos = this.videos.filter(({ id }) => id !== videoId);
			return null;
		}
		if (path === "/social-accounts") {
			if (method === "DELETE") {
				const url = new URLSearchParams(search).get("url");
				this.accounts = this.accounts.filter((account) => account.url !== url);
				return null;
			}
			const handle = String(body.account).replace(/^@/, "");
			const account = { platform: "instagram" as const, handle, url: `https://www.instagram.com/${handle}/` };
			this.accounts = [...this.accounts, account];
			return { data: account };
		}
		if (itemId && postId) {
			const known = this.videos.find(({ id }) => id === postId);
			const guest = this.guestPosts.find(({ id }) => id === postId)!;
			const others = (known?.menuItemIds ?? []).filter((id) => id !== itemId);
			const menuItemIds = method === "PUT" ? [...others, itemId] : others;
			const linked = { ...(known ?? { ...guest, draftReason: null, isGuestPost: true }), menuItemIds };
			this.videos = this.videos.filter((video) => video !== known);
			if (menuItemIds.length > 0) this.videos = [...this.videos, linked];
			return null;
		}
		if (reviewId) {
			const reply =
				method === "DELETE"
					? null
					: { body: String(body.body), isPublished: this.isReplyShown, updatedMs: NOW_MS, lockNo: 0 };
			this.voices = this.voices.map((voice) => (voice.id === reviewId ? { ...voice, reply } : voice));
			return reply && { data: reply };
		}
		if (commentId) {
			const [review, rows] = Object.entries(this.comments).find(([, all]) => all.some(({ id }) => id === commentId))!;
			const added = { ...commentOf(0), id: String(body.id), replyToId: commentId, isStore: true, authorName: null };
			const reply = { ...added, body: String(body.body), createdMs: NOW_MS };
			this.comments = { ...this.comments, [review]: [...rows, reply] };
			return { data: reply };
		}
		if (removedId && method === "DELETE") {
			const without = (rows: VoiceComment[]) => rows.filter(({ id }) => id !== removedId);
			this.comments = Object.fromEntries(Object.entries(this.comments).map(([id, rows]) => [id, without(rows)]));
			return null;
		}
		if (flaggedId) {
			const flag = <T extends { id: string }>(row: T) => (row.id === flaggedId ? { ...row, isFlagged: true } : row);
			this.voices = this.voices.map(flag);
			this.comments = Object.fromEntries(Object.entries(this.comments).map(([id, rows]) => [id, rows.map(flag)]));
			return null;
		}
		if (reportId) {
			const before = this.reports.find(({ id }) => id === reportId)!;
			const answer = body.answer as NonNullable<StoreReport["answer"]>;
			const isReviewed = before.field === "name" || before.field === "closed";
			const status = answer === "disputed" ? "rejected" : isReviewed ? "pending" : "actioned";
			const answeredName = (body.name as string | undefined) ?? null;
			const after: StoreReport = { ...before, answer, answeredName, answeredMs: NOW_MS, status };
			this.reports = this.reports.map((report) => (report === before ? after : report));
			return { data: after };
		}
		return undefined;
	}
}

/** `openStore` の後に呼ぶ。料理は 12 品（6 品目は非公開、8 品目は種類が未設定） */
export async function openCare(page: Page, count = 12): Promise<FakeCare> {
	const care = new FakeCare(await openDishes(page, count));
	await page.route(
		(url) =>
			new RegExp(`/stores/${STORE_ID}/(?:page|videos|social-accounts|voices|menu-items/[^/]+/posts)(?:/|$)`).test(
				url.pathname,
			),
		(route) => care.handle(route),
	);
	return care;
}
