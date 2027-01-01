import type { BillingOverview } from "@shared/contracts/billing";
import type { CourseList, StoreCourse } from "@shared/contracts/courses";
import type { ItemPostCounts, ItemPosts } from "@shared/contracts/menus";
import type { PhotoList, StorePhoto } from "@shared/contracts/storeMedia";
import type { NewsList } from "@shared/contracts/storeNews";
import type { GuestPostPage, SocialAccountList, VideoList } from "@shared/contracts/storeVideos";
import type { StoreReportList, VoiceCommentPage, VoicePage, VoiceSummary } from "@shared/contracts/voices";
import type { StoreImage } from "@shared/domain/storeImage";
import { catalogOf, idOf, LONG_NAME } from "./dishes";
import { pageOf } from "./storePage";
import { TODAY } from "./test";

/**
 * 料理・コース・写真・動画・お知らせ・口コミの API の代わり。0 件・1 件・多数（料理は 300 件）を、本物の API と同じ形で返す。
 * 名前はわざと長いものを混ぜる（はみ出しは、短い見本では見つからない）。
 */
const NOW_MS = Date.parse(`${TODAY}T19:10:00+09:00`);
const DAY_MS = 86_400_000;
const SQUARE =
	"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='4' height='3'%3E%3Crect width='4' height='3' fill='%23b98a5a'/%3E%3C/svg%3E";
const image: StoreImage = {
	path: `local/store-media/${idOf(1)}/${idOf(1)}/x50y50`,
	focal: { x: 50, y: 50 },
	thumbUrl: SQUARE,
	mediumUrl: SQUARE,
	fullUrl: SQUARE,
};

const courseOf = (index: number): StoreCourse => ({
	id: idOf(2000 + index),
	name: index === 1 ? LONG_NAME : `おまかせ ${index + 6} 品コース`,
	description: "刺身・焼き鳥・土鍋ごはんまで。",
	priceAmount: index === 2 ? null : 5500 + index * 500,
	priceCurrency: "JPY",
	priceUnit: "person",
	durationMinutes: 120,
	minParty: 2,
	maxParty: 12,
	leadMinutes: 0,
	cutoffDays: 1,
	cutoffMinute: 1260,
	dailyLimit: 20,
	daysOfWeek: [0, 1, 2, 3, 4],
	availableFrom: null,
	availableUntil: null,
	servicePeriodIds: [],
	seatTypeIds: [],
	images: index % 2 === 0 ? [image] : [],
	translations: {},
	isWebVisible: index !== 3,
	isActive: index < 5,
	sortOrder: index,
	lockNo: 0,
	upcomingCount: index * 3,
	dishNames: ["刺身", "焼き鳥"],
	payment: index === 0 ? { name: "予約金", kind: "deposit", isConditional: true } : null,
});
const courses = (count: number): CourseList => ({
	courses: Array.from({ length: count }, (_, index) => courseOf(index)),
	servicePeriods: [{ id: idOf(1), name: "ディナー", startMinute: 1020, endMinute: 1380 }],
	seatTypes: [{ id: idOf(1), name: "個室" }],
});

const photoOf = (index: number): StorePhoto => ({
	id: idOf(3000 + index),
	kind: index === 0 ? "exterior" : index % 3 === 0 ? "interior" : "staff",
	image: { ...image, thumbUrl: `${SQUARE}#${index}` },
	width: 1600,
	height: 1200,
	caption: index === 1 ? LONG_NAME : null,
	isPublished: index !== 2,
	sortOrder: index,
	createdMs: NOW_MS - DAY_MS,
});
const photos = (count: number): PhotoList => ({
	photos: Array.from({ length: count }, (_, index) => photoOf(index)),
	canPublish: true,
	isLinked: true,
});

const videos = (count: number): VideoList => ({
	videos: Array.from({ length: count }, (_, index) => ({
		id: idOf(8000 + index),
		provider: (["instagram", "tiktok", "youtube", null] as const)[index % 4]!,
		url: index % 4 === 3 ? null : "https://example.com/post",
		thumbnailUrl: index % 5 === 4 ? null : SQUARE,
		dishName: "焼き鳥",
		dishCategoryId: "yakitori",
		playback: index % 7 === 6 ? "not_playable" : "playable",
		menuItemIds: index % 4 === 1 ? [] : [idOf(3000 + (index % 3))],
		draftReason:
			index % 6 === 5 ? (["stopped", "by_author", "item_deleted"] as const)[Math.floor(index / 6) % 3]! : null,
		isGuestPost: false,
	})),
	menuItems: Array.from({ length: count === 0 ? 0 : 12 }, (_, index) => ({
		id: idOf(3000 + index),
		name: index === 1 ? LONG_NAME : `料理 ${index + 1}`,
		sectionName: "焼き物",
		dishCategoryId: "yakitori",
	})),
	canPublish: true,
	isLinked: true,
});
const news = (count: number): NewsList => ({
	news: Array.from({ length: count }, (_, index) => ({
		id: idOf(10000 + index),
		title: index === 1 ? LONG_NAME.slice(0, 60) : `年末年始の営業について ${index + 1}`,
		body: "12 月 31 日から 1 月 3 日まで休業します。",
		image: index % 3 === 1 ? image : null,
		translations: {},
		showsOnBooking: index === 0,
		startsMs: NOW_MS + (index % 4 === 1 ? 2 : -20) * DAY_MS,
		endsMs: NOW_MS + (index % 4 === 2 ? -1 : 14) * DAY_MS,
		isPublished: index % 4 !== 3,
		updatedMs: NOW_MS - DAY_MS,
		lockNo: 0,
	})),
	canPublish: true,
	isLinked: true,
});
const voices = (count: number): VoicePage => ({
	items: Array.from({ length: count }, (_, index) => ({
		id: idOf(11000 + index),
		kind: index % 4 === 3 ? "post" : "review",
		dishName: "焼き鳥",
		authorName: index % 5 === 4 ? null : index === 1 ? LONG_NAME : "見本の利用者",
		rating: index % 4 === 3 ? null : 5 - (index % 4),
		comment: index % 6 === 5 ? null : "料理の提供が早く、つくねがおいしかったです。\n次は予約して伺います。",
		thumbnailUrl: index % 2 === 1 ? SQUARE : null,
		url: index % 4 === 3 ? "https://example.com/post" : null,
		createdMs: NOW_MS - index * DAY_MS,
		reply:
			index % 3 === 0 && index % 4 !== 3
				? { body: "ご来店ありがとうございました。", isPublished: true, updatedMs: NOW_MS - DAY_MS, lockNo: 0 }
				: null,
		isFlagged: index === 2,
	})),
	nextCursor: count > 1 ? "next" : null,
});
const comments = (hasAny: boolean): VoiceCommentPage => ({
	items: (hasAny ? [false, true] : []).map((isStore, index) => ({
		id: idOf(13_000 + index),
		replyToId: isStore ? idOf(13_000) : null,
		isStore,
		authorName: isStore ? null : "見本の利用者 2",
		body: isStore ? "個室は 8 名様までご利用いただけます。" : "個室はありますか。",
		createdMs: NOW_MS - (2 - index) * DAY_MS,
		isFlagged: false,
	})),
	nextCursor: null,
});
const reports = (count: number): StoreReportList => ({
	reports: Array.from({ length: count }, (_, index) => ({
		id: idOf(12000 + index),
		field: (["opening_hours", "name", "closed", "opening_hours"] as const)[index % 4]!,
		proposedValue: ["日曜日は 21 時に閉店していました", LONG_NAME, null, "月曜日は定休日でした"][index % 4]!,
		currentValue: index % 4 === 1 ? "見本酒場" : null,
		answer: index % 4 === 3 ? "accepted" : null,
		answeredMs: index % 4 === 3 ? NOW_MS - DAY_MS : null,
		status: index % 4 === 3 ? "actioned" : "pending",
		createdMs: NOW_MS - 2 * DAY_MS,
		answerByMs: NOW_MS + (index === 2 ? -1 : 5) * DAY_MS,
		answeredName: null,
	})),
});

/** `path` は店の id から先。ここに無い口なら undefined */
/** 請求の概要のうち、料理の一覧が使用する «公開の条件に必要な数»。金額は試験用の架空の値 */
export const billingOf = (storeId: string): BillingOverview => ({
	currency: "JPY",
	today: TODAY,
	isMock: true,
	stores: [
		{
			storeId,
			name: "",
			contract: {
				planName: "試験用プラン",
				status: "active",
				items: [],
				startedOn: "2026-10-01",
				trialEndsOn: null,
				cancelOn: null,
				rules: [
					{
						rule: "listed",
						name: "店舗情報の掲載割引",
						amountMinor: 200,
						state: "unmet",
						graceDaysLeft: 0,
						judgedOn: TODAY,
						checks: [
							{ check: "menu_items", isMet: true, current: 24, need: 10 },
							{ check: "photos", isMet: false, current: 3, need: 5 },
						],
					},
				],
				visits: null,
			},
		},
	],
	next: null,
	isOnHold: false,
	due: null,
	payment: { method: "card", brand: null, last4: null },
	contact: { name: null, defaultName: "", email: null, ccEmails: [] },
});

export function shopData(kind: string, path: string): unknown {
	const size = (many: number) => (kind === "empty" ? 0 : kind === "one" ? 1 : many);
	if (/^\/menu-items\/[^/]+\/posts$/.test(path)) {
		return { linked: [], candidates: { items: [], nextCursor: null } } satisfies ItemPosts;
	}
	if (/^\/menu-items\/[^/]+\/posts\/counts$/.test(path)) {
		return { guestPosts: 0, reviews: 0, addedPosts: 0 } satisfies ItemPostCounts;
	}
	// 1 件目の口コミにだけ、お客様のコメントと店舗の返信がある
	if (/^\/voices\/review\/[^/]+\/comments$/.test(path)) return comments(path.includes(idOf(11_000)));
	switch (path) {
		case "/page":
			return pageOf("full");
		case "/menu-items":
			return catalogOf(size(300));
		case "/courses":
			return courses(size(8));
		case "/photos":
			return photos(size(40));
		case "/videos":
			return videos(size(18));
		case "/social-accounts":
			return {
				accounts:
					size(1) === 0
						? []
						: [
								{
									platform: "instagram",
									handle: "izakaya_mihon",
									url: "https://www.instagram.com/izakaya_mihon/",
								},
							],
			} satisfies SocialAccountList;
		case "/videos/guest-posts":
			return {
				items: videos(size(12)).videos.map((video, index) => ({
					...video,
					dishCategoryId: "yakitori",
					addedMs: NOW_MS - index * DAY_MS,
				})),
				nextCursor: null,
			} satisfies GuestPostPage;
		case "/news":
			return news(size(9));
		case "/voices/summary":
			return {
				reviewCount: size(24),
				averageRating: size(24) === 0 ? null : 4.1,
				postCount: size(8),
				openReportCount: size(2),
				canPublish: true,
				isLinked: true,
			} satisfies VoiceSummary;
		case "/voices":
			return voices(size(20));
		case "/voices/reports":
			return reports(size(4));
	}
}
