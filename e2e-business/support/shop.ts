import type { CourseList, StoreCourse } from "@shared/contracts/courses";
import type { MenuDetail, MenuList, MenuSummary } from "@shared/contracts/menus";
import type { PhotoList, StorePhoto } from "@shared/contracts/storeMedia";
import type { NewsList } from "@shared/contracts/storeNews";
import type { GuestPostPage, VideoList } from "@shared/contracts/storeVideos";
import type { StoreReportList, VoicePage, VoiceSummary } from "@shared/contracts/voices";
import type { MenuItem } from "@shared/domain/menu";
import type { StoreImage } from "@shared/domain/storeImage";
import { TODAY } from "./test";

/**
 * メニュー・コース・写真・動画・お知らせ・口コミの API の代わり。0 件・1 件・品 200 を、本物の API と同じ形で返す。
 * 名前はわざと長いものを混ぜる（はみ出しは、短い見本では見つからない）。
 */
const NOW_MS = Date.parse(`${TODAY}T19:10:00+09:00`);
const DAY_MS = 86_400_000;
const LONG_NAME = "北海道厚岸産の牡蠣と季節の根菜の土手鍋、自家製の白味噌と柚子胡椒を添えて（2 名様から）";
export const MENU_ID = idOf(1);

function idOf(n: number): string {
	return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}
const SQUARE =
	"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='4' height='3'%3E%3Crect width='4' height='3' fill='%23b98a5a'/%3E%3C/svg%3E";
/** 料理の写真は 9:16 で返る */
const PORTRAIT =
	"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='16'%3E%3Crect width='9' height='16' fill='%23b98a5a'/%3E%3C/svg%3E";
const image: StoreImage = {
	path: `local/store-media/${idOf(1)}/${idOf(1)}/x50y50`,
	focal: { x: 50, y: 50 },
	thumbUrl: SQUARE,
	mediumUrl: SQUARE,
	fullUrl: SQUARE,
};

const itemOf = (index: number, sectionId: string): MenuItem => ({
	id: idOf(1000 + index),
	menuId: MENU_ID,
	sectionId,
	name: index === 1 ? LONG_NAME : `焼き鳥の盛り合わせ ${index + 1}`,
	description: index % 3 === 0 ? "塩とたれを半分ずつ。焼き上がりまで 15 分ほどかかります" : null,
	priceAmount: index % 9 === 4 ? null : 480 + index * 10,
	takeoutPriceAmount: null,
	deliveryPriceAmount: null,
	priceCurrency: "JPY",
	priceIncludesTax: true,
	isAlcohol: false,
	priceNote: null,
	photos: index % 2 === 0 ? [{ id: idOf(20000 + index), thumbnailUrl: PORTRAIT, imageUrl: PORTRAIT }] : [],
	allergenStatus: "unchecked",
	allergens: [],
	mayContain: [],
	allergenCheckedMs: null,
	labels: [],
	isSignature: false,
	stock: index === 2 ? "today" : "available",
	isHidden: index === 5,
	serveFromMinute: null,
	serveUntilMinute: null,
	translations: {},
	dishCategory: index % 80 === 7 ? null : { id: "yakitori", name: "焼き鳥" },
	options: [],
	sortOrder: index,
	lockNo: 0,
});
const menuOf = (n: number, part: Partial<MenuSummary>): MenuSummary => ({
	id: idOf(n),
	kind: "regular",
	name: "グランドメニュー",
	description: null,
	translations: {},
	status: "published",
	publishAtMs: null,
	lastPublishedMs: NOW_MS - 3 * DAY_MS,
	validFrom: null,
	validUntil: null,
	itemCount: 200,
	soldOutCount: 1,
	unpricedCount: 22,
	uncategorizedCount: 3,
	allergenUncheckedCount: 200,
	updatedMs: NOW_MS - DAY_MS,
	lockNo: 0,
	...part,
});
function menus(count: number): MenuList {
	const all = [
		menuOf(1, count === 1 ? { itemCount: 1, soldOutCount: 0, unpricedCount: 0 } : {}),
		menuOf(2, { kind: "seasonal", name: LONG_NAME, status: "scheduled", publishAtMs: NOW_MS + 2 * DAY_MS }),
		menuOf(3, { kind: "lunch", name: "ランチ", status: "draft", lastPublishedMs: null }),
		menuOf(4, { name: "グランドメニュー（秋）", status: "past" }),
	];
	return { menus: all.slice(0, count), canPublish: true, isLinked: true };
}
function menu(count: number): MenuDetail {
	const sections = Array.from({ length: Math.ceil(count / 10) }, (_, index) => ({
		id: idOf(100 + index),
		name: index === 0 ? "炭火でじっくり焼き上げる、本日のおすすめの焼き物" : `区分 ${index + 1}`,
		translations: {},
		sortOrder: index,
	}));
	return {
		menu: menuOf(1, { itemCount: count }),
		sections,
		items: Array.from({ length: count }, (_, index) => itemOf(index, sections[Math.floor(index / 10)].id)),
		tax: { standard: 1000, food: 800 },
		serviceDate: TODAY,
		canPublish: true,
		replaces: null,
	};
}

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
		isOfficial: index % 3 === 0,
		isPublished: index % 6 !== 5,
		isPinned: index === 0,
		playback: index % 7 === 6 ? "not_playable" : "playable",
		menuItemIds: index % 4 === 1 ? [] : [idOf(3000 + (index % 3))],
		addedMs: NOW_MS - index * DAY_MS,
	})),
	accounts:
		count === 0
			? []
			: [
					{
						id: idOf(9000),
						platform: "instagram",
						handle: "izakaya_mihon",
						url: "https://www.instagram.com/izakaya_mihon/",
						isConfirmed: false,
						confirmCode: "NB-0000AAAA",
					},
				],
	menuItems: Array.from({ length: count === 0 ? 0 : 12 }, (_, index) => ({
		id: idOf(3000 + index),
		name: index === 1 ? LONG_NAME : `料理 ${index + 1}`,
		menuName: "グランドメニュー",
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
			index % 3 === 0
				? { body: "ご来店ありがとうございました。", isPublished: true, updatedMs: NOW_MS - DAY_MS, lockNo: 0 }
				: null,
		isFlagged: index === 2,
	})),
	nextCursor: count > 1 ? "next" : null,
});
const reports = (count: number): StoreReportList => ({
	reports: Array.from({ length: count }, (_, index) => ({
		id: idOf(12000 + index),
		field: (["opening_hours", "name", "closed", "opening_hours"] as const)[index % 4]!,
		proposedValue: ["日曜日は 21 時に閉店していました", LONG_NAME, null, "月曜日は定休日でした"][index % 4]!,
		currentValue: index % 4 === 1 ? "見本酒場" : null,
		answer: index % 4 === 3 ? "accepted" : null,
		answeredMs: index % 4 === 3 ? NOW_MS - DAY_MS : null,
		createdMs: NOW_MS - 2 * DAY_MS,
		answerByMs: NOW_MS + (index === 2 ? -1 : 5) * DAY_MS,
	})),
});

/** `path` は店の id から先。ここに無い口なら undefined */
export function shopData(kind: string, path: string): unknown {
	const size = (many: number) => (kind === "empty" ? 0 : kind === "one" ? 1 : many);
	switch (path) {
		case "/menus":
			return menus(size(4));
		case `/menus/${MENU_ID}`:
			return menu(size(200));
		case "/courses":
			return courses(size(8));
		case "/photos":
			return photos(size(40));
		case "/videos":
			return videos(size(18));
		case "/videos/guest-posts":
			return { items: videos(size(12)).videos, nextCursor: null } satisfies GuestPostPage;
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
