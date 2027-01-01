import type { Page, Route } from "@playwright/test";
import type { OpsContent, OpsContentReport, OpsContentStop, OpsStoreReport } from "@shared/contracts/ops";
import type { ChangeRequestReview, DisputeReview, ReviewStore, VerificationReview } from "@shared/contracts/stores";
import { ADDRESS, ago, id, NAME, NOW, PHONE } from "./storePage";
import { openSetup } from "./storeSetup";

/**
 * #2380 運営の画面（掲載内容の審査・店舗の申請・本人確認）の API の代わり。
 * 書き込みの後に一覧から外れることを確認するため、状態を保持する。条件の判定は、api の結合テストが見ている。
 */
const DAY_MS = 86_400_000;
const unresolved = { resolvedMs: null, resolvedByName: null };
export const resolved = { resolvedMs: NOW - DAY_MS, resolvedByName: "山田 太郎" };
/** 長い氏名 */
const LONG_NAME = "佐々木 アレクサンドラ 凛太郎（掲載内容の審査担当）";

export const contentReportOf = (n: number, values: Partial<OpsContentReport> = {}): OpsContentReport => ({
	id: id(5_000 + n),
	kind: "comment",
	restaurantName: NAME,
	isFromStore: false,
	reason: "spam",
	detail: null,
	comment: "料理と関係のない宣伝です。詳しくはプロフィールのリンクをご覧ください。",
	rating: null,
	thumbnailUrl: null,
	url: null,
	isRemoved: false,
	isStoreReply: false,
	createdMs: NOW - n * DAY_MS,
	status: "pending",
	note: null,
	...unresolved,
	...values,
});
export const opsReportOf = (n: number, values: Partial<OpsStoreReport> = {}): OpsStoreReport => ({
	id: id(5_100 + n),
	reason: "no_store",
	storeName: NAME,
	restaurantId: id(21),
	field: "opening_hours",
	currentValue: null,
	proposedValue: "日曜日は 21 時に閉店していました",
	storeAnswer: null,
	storeAnswerValue: null,
	createdMs: NOW - n * DAY_MS,
	storeAnsweredMs: null,
	status: "pending",
	isRequested: false,
	previousStatus: null,
	isShownClosed: false,
	note: null,
	...unresolved,
	...values,
});
export const stopOf = (n: number, values: Partial<OpsContentStop> = {}): OpsContentStop => ({
	id: id(5_200 + n),
	kind: "menu_photo",
	storeName: NAME,
	title: "焼き鳥",
	imageUrl: null,
	url: null,
	fileUrl: `https://media.example.com/stops/${n}.webp`,
	isVideo: false,
	reason: "店舗と関係のない画像のため",
	stoppedMs: NOW - n * DAY_MS,
	stoppedByName: "山田 太郎",
	...values,
});
const contentOf = (n: number, values: Partial<OpsContent>): OpsContent => ({
	kind: "menu_photo",
	id: id(5_300 + n),
	storeId: id(80),
	storeName: NAME,
	title: null,
	body: null,
	imageUrl: null,
	url: null,
	publishedMs: NOW - n * DAY_MS,
	...values,
});
const reviewStore = (part: Partial<ReviewStore> = {}): ReviewStore => ({
	id: id(80),
	name: NAME,
	organizationName: "株式会社 灯り商店ホールディングス",
	restaurantId: id(21),
	restaurantName: NAME,
	restaurantAddress: ADDRESS,
	restaurantPhones: [{ value: PHONE, source: "import" }],
	verificationStatus: "verified",
	...part,
});
export const requestOf = (n: number, values: Partial<ChangeRequestReview> = {}): ChangeRequestReview => ({
	id: id(5_400 + n),
	kind: "name",
	status: "pending",
	before: { name: "灯り" },
	after: { name: "炭火焼鳥と土鍋ごはん 灯り" },
	reason: "お客様の報告を店舗が認めた",
	rejectCode: null,
	createdAt: ago(n),
	reviewedAt: null,
	reviewedByName: null,
	withdrawn: null,
	store: reviewStore(),
	similar: [],
	...values,
});
const verificationOf = (n: number, values: Partial<VerificationReview>): VerificationReview => ({
	id: id(5_500 + n),
	method: "document",
	status: "pending",
	createdAt: ago(n),
	reviewedAt: null,
	reviewedByName: null,
	rejectCode: null,
	store: reviewStore({ verificationStatus: "pending" }),
	hasDocument: true,
	isCodePassed: false,
	websiteUrl: null,
	previousCount: 0,
	isTakenByOther: false,
	...values,
});
const disputeOf = (n: number, values: Partial<DisputeReview>): DisputeReview => ({
	id: id(5_600 + n),
	status: "open",
	reviewedAt: null,
	reviewedByName: null,
	restaurantName: NAME,
	current: reviewStore(),
	claimant: reviewStore({ id: id(81), name: "灯り", organizationName: "見本フーズ" }),
	currentDocumentId: id(98),
	claimantDocumentId: null,
	respondBy: new Date(NOW + 5 * DAY_MS).toISOString(),
	createdAt: ago(n),
	...values,
});

export const LONG_COMMENT =
	"提供まで 30 分以上かかりました。店員の方に声をかけても返事がなく、隣の席には後から注文した料理が先に届いていました。\n子ども連れだったため、途中で退店しました。";
type Queue<T> = { pending: T[]; done: T[] };
type Sent = { method: string; path: string; body: Record<string, unknown> | null };

export class FakeOps {
	reports: Queue<OpsContentReport> = {
		pending: [
			contentReportOf(6, { detail: "同じ内容を、ほかの店舗にも書き込んでいます。" }),
			contentReportOf(5, {
				isStoreReply: true,
				isFromStore: false,
				reason: "misinformation",
				comment: "ご指摘の内容は事実と異なります。お客様は、ご予約の時間に 40 分遅れて来店されています。",
			}),
			contentReportOf(4, { kind: "review", rating: 2, comment: LONG_COMMENT, isFromStore: true, status: "reviewing" }),
			contentReportOf(3, {
				kind: "post",
				reason: "rights",
				url: "https://www.tiktok.com/@mihon/video/1",
				comment: null,
			}),
			contentReportOf(2, { isRemoved: true, comment: "予約の電話がつながりません。" }),
		],
		done: [
			contentReportOf(7, { ...resolved, status: "actioned", isRemoved: true, note: "宣伝を目的とした書き込みのため" }),
			contentReportOf(8, {
				kind: "review",
				rating: 1,
				comment: LONG_COMMENT,
				status: "rejected",
				resolvedMs: NOW - 2 * DAY_MS,
				resolvedByName: LONG_NAME,
			}),
			// 担当者の記録が無い過去の通報
			contentReportOf(40, {
				kind: "post",
				url: "https://www.tiktok.com/@mihon/video/2",
				comment: null,
				status: "rejected",
			}),
		],
	};
	storeReports: Queue<OpsStoreReport> = {
		pending: [
			opsReportOf(12, {
				reason: "no_answer",
				field: "menu",
				proposedValue: "唐揚げの価格が 680 円から 720 円に変わっていました",
			}),
			opsReportOf(6, {
				reason: "store_accepted",
				field: "name",
				currentValue: "灯り",
				proposedValue: null,
				storeAnswer: "accepted",
				storeAnswerValue: "炭火焼鳥と土鍋ごはん 灯り",
				storeAnsweredMs: NOW - 5 * DAY_MS,
				isRequested: true,
			}),
			opsReportOf(5, {
				reason: "store_accepted",
				field: "closed",
				proposedValue: null,
				storeAnswer: "accepted",
				storeAnsweredMs: NOW - 4 * DAY_MS,
			}),
			opsReportOf(4, { reason: "reported_again", previousStatus: "rejected" }),
			opsReportOf(3, {
				reason: "store_closed",
				isShownClosed: true,
				field: "course",
				proposedValue: "飲み放題の時間が 90 分でした",
			}),
			opsReportOf(2, { field: "closed", proposedValue: null, storeName: "灯り 二子玉川", previousStatus: "actioned" }),
		],
		done: [
			opsReportOf(9, {
				...resolved,
				reason: null,
				status: "actioned",
				field: "name",
				currentValue: NAME,
				proposedValue: null,
				storeAnswer: "accepted",
				storeAnswerValue: "炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前店",
				storeAnsweredMs: NOW - 3 * DAY_MS,
				note: "店舗の公式サイトで店名を確認した",
			}),
			// 店舗の回答だけで完了した報告
			opsReportOf(10, { reason: null, status: "rejected", storeAnswer: "disputed", storeAnsweredMs: NOW - 2 * DAY_MS }),
			opsReportOf(40, { reason: null, status: "actioned", field: "closed", proposedValue: null, isShownClosed: true }),
		],
	};
	contents: OpsContent[] = [
		contentOf(1, { title: "鶏の唐揚げ" }),
		contentOf(2, { kind: "post", title: "唐揚げ", url: "https://www.tiktok.com/@mihon/video/1" }),
		contentOf(3, {
			kind: "news",
			title: "年末年始の営業について",
			body: "12月31日から1月3日まで、お休みをいただきます。",
		}),
		contentOf(4, { kind: "reply", body: "ご来店ありがとうございました。次回は塩味もお試しください。" }),
		contentOf(5, { kind: "photo", title: "窓側の席" }),
	];
	stops: OpsContentStop[] = [
		stopOf(1, {
			kind: "post",
			title: "唐揚げ",
			url: "https://www.tiktok.com/@mihon/video/3",
			fileUrl: null,
			reason: "権利者から申し出があったため",
		}),
		stopOf(2),
		stopOf(3, {
			kind: "post",
			title: "鍋料理",
			url: "https://www.instagram.com/p/mihon/",
			fileUrl: null,
			reason:
				"投稿した方から、本人の許可を得ずに掲載されているという申し出がありました。店舗に確認した結果、掲載の許可を得ていないことが分かったため、停止しました。",
			stoppedByName: LONG_NAME,
		}),
		// 担当者と理由の記録が無い停止
		stopOf(4, {
			storeName: "灯り 二子玉川",
			title: "唐揚げ",
			fileUrl: "https://media.example.com/stops/4.mp4",
			isVideo: true,
			reason: null,
			stoppedByName: null,
		}),
		stopOf(5, { kind: "photo", title: "窓側の席" }),
	];
	/** 次のページ。続きを表示すると加わる */
	nextStops: OpsContentStop[] = [];
	requests: Queue<ChangeRequestReview> = {
		pending: [
			requestOf(2),
			requestOf(1, { kind: "closure", before: {}, after: { closedOn: "2026-12-31" }, reason: null }),
		],
		done: [
			requestOf(6, { status: "withdrawn", withdrawn: { at: ago(1), reason: "by_store" } }),
			requestOf(7, {
				kind: "closure",
				before: {},
				after: { closedOn: "2026-12-20" },
				reason: null,
				status: "withdrawn",
				withdrawn: { at: ago(2), reason: "operator_changed" },
			}),
			requestOf(8, { status: "approved", reviewedAt: ago(3), reviewedByName: "山田 太郎" }),
			requestOf(9, { status: "rejected", rejectCode: "name_mismatch", reviewedAt: ago(4), reviewedByName: LONG_NAME }),
			requestOf(10, {
				kind: "location",
				before: { address: ADDRESS },
				after: { address: "東京都世田谷区三軒茶屋 1-0-0" },
				reason: "移転しました",
				status: "withdrawn",
				withdrawn: { at: ago(5), reason: null },
			}),
		],
	};
	verifications: Queue<VerificationReview> = {
		pending: [verificationOf(2, { previousCount: 2, isTakenByOther: true })],
		done: [
			verificationOf(5, { status: "approved", reviewedAt: ago(1), reviewedByName: "山田 太郎" }),
			verificationOf(6, { status: "rejected", rejectCode: "unreadable", reviewedAt: ago(2), reviewedByName: null }),
		],
	};
	disputes: Queue<DisputeReview> = {
		pending: [disputeOf(2, {})],
		done: [disputeOf(6, { status: "moved", reviewedAt: ago(1), reviewedByName: "山田 太郎" })],
	};
	readonly sent: Sent[] = [];
	/** ほかの担当者が先に対応した項目の ID */
	readonly taken = new Set<string>();
	/** 管理者の権限が無い担当者か。登録者の決定だけは、404 で断られる */
	isSupport = false;

	empty(): void {
		for (const queue of [this.reports, this.storeReports, this.requests, this.verifications, this.disputes])
			Object.assign(queue, { pending: [], done: [] });
		this.contents = [];
		this.stops = [];
	}

	async handle(route: Route): Promise<void> {
		const request = route.request();
		const { pathname, searchParams } = new URL(request.url());
		const path = pathname.slice("/v1/admin/".length);
		const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
		const fail = (status: number, code: string) =>
			route.fulfill({ status, json: { success: false, data: null, code, errorCode: code, details: {} } });
		const queues: Record<string, Queue<{ id: string }>> = {
			"content-reports": this.reports,
			"store-reports": this.storeReports,
			"change-requests": this.requests,
			verifications: this.verifications,
			disputes: this.disputes,
		};
		const [head, target, last] = path.split("/") as [string, string?, string?];
		if (request.method() === "GET") {
			if (head === "contents")
				return ok({
					items: this.contents.filter(({ kind }) => (searchParams.get("kind") ?? kind) === kind),
					nextCursor: null,
				});
			if (head === "content-stops") {
				const isNext = searchParams.has("cursor");
				return ok({
					items: isNext ? this.nextStops : this.stops,
					nextCursor: !isNext && this.nextStops.length > 0 ? "next" : null,
				});
			}
			const queue = target ? undefined : queues[head];
			return queue ? ok(queue[searchParams.get("status") === "done" ? "done" : "pending"]) : route.fallback();
		}
		const body = request.postData() ? (request.postDataJSON() as Record<string, unknown>) : null;
		this.sent.push({ method: request.method(), path, body });
		const isTaken = this.taken.has(target ?? "");
		if (head === "content-stops") {
			this.stops = this.stops.filter(({ id }) => id !== target);
			return isTaken ? fail(404, "NOT_FOUND") : route.fulfill({ status: 204 });
		}
		if (head === "contents") {
			const contentId = last!;
			this.contents = this.contents.filter(({ id }) => id !== contentId);
			return this.taken.has(contentId) ? fail(409, "EDITED_BY_OTHERS") : route.fulfill({ status: 204 });
		}
		if (head === "disputes" && this.isSupport) return fail(404, "NOT_FOUND");
		const queue = queues[head]!;
		if (body?.decision !== "escalate") queue.pending = queue.pending.filter(({ id }) => id !== target);
		const isReport = head === "content-reports" || head === "store-reports";
		return isTaken
			? fail(409, isReport ? "EDITED_BY_OTHERS" : "VERIFICATION_NOT_PENDING")
			: route.fulfill({ status: 204 });
	}
}

/** 運営に登録された人として、画面を開けるようにする */
export async function openOps(page: Page, options: { theme?: "light" | "dark" } = {}): Promise<FakeOps> {
	await openSetup(page, { isOperator: true, theme: options.theme });
	const ops = new FakeOps();
	await page.route(
		(url) =>
			/^\/v1\/admin\/(content-reports|store-reports|contents|content-stops|change-requests|verifications|disputes)(\/|$)/.test(
				url.pathname,
			),
		(route) => ops.handle(route),
	);
	return ops;
}
