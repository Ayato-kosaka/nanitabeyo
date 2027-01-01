import { AMENITIES, PAGE_ITEMS, type StorePage } from "@shared/contracts/stores";
import { TODAY } from "./test";

/** 店舗ページの登録内容の見本。店舗の設定の画面と、店舗ページの公開の状態を読む画面（投稿・口コミ）で使う */
export type SetupKind = "full" | "bare";
export const NAME = "炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前本店";
export const ADDRESS = "東京都世田谷区太子堂 4-0-0 見本ビルディング三軒茶屋 地下1階 奥";
export const PHONE = "+81300000021";
export const URL_LONG = "https://akari-sangenjaya-ekimae-honten.example.com/shop/information/index.html";
export const NOW = Date.parse(`${TODAY}T18:00:00+09:00`);
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

export const pageOf = (kind: SetupKind): StorePage => {
	const isFull = kind === "full";
	const text = (value: string) => (isFull ? value : null);
	return {
		basic: {
			lockNo: 3,
			displayName: text(NAME),
			nameKana: text("スミビヤキトリトドナベゴハン アカリ サンゲンジャヤエキマエホンテン"),
			shortName: text("三茶本店"),
			nameEn: text("Akari Charcoal Yakitori & Clay Pot Rice, Sangenjaya Station Main Store"),
			headline: text("朝びきの鶏を、紀州の炭で。締めは一組ずつ炊く土鍋ごはん。"),
			description: text("店主が毎朝選ぶ鶏を、注文が入ってから串に打ちます。".repeat(8)),
			accessNote: text("駅の南口を出て右へ。1 階が花屋のビルの、奥の階段を下りてください。"),
			phone: text(PHONE),
			website: text(URL_LONG),
			paymentMethods: isFull ? ["cash", "credit_card", "qr_payment"] : [],
			amenities: isFull ? AMENITIES.slice(0, 9) : [],
			hasPrivateRoom: isFull || null,
			canPrivateHire: isFull || null,
			hasParking: isFull ? false : null,
			welcomesChildren: isFull || null,
			smoking: isFull ? "none" : null,
			budgetLunchAmount: isFull ? 1200 : null,
			budgetDinnerAmount: isFull ? 5500 : null,
		},
		master: {
			name: NAME,
			address: ADDRESS,
			latitude: 35.643,
			longitude: 139.671,
			lockedFields: isFull ? ["name", "address"] : [],
		},
		links: [
			{ kind: "phone", value: PHONE, source: isFull ? "owner" : "import", fetchedAt: ago(20), isHidden: false },
			{ kind: "website", value: URL_LONG, source: "import", fetchedAt: ago(400), isHidden: isFull },
		],
		isPublic: isFull,
		isPublished: isFull,
		pausedSlots: [],
		isVerified: isFull,
		isDemo: false,
		disputeRespondBy: null,
		publicPath: `/restaurant/${id(21)}`,
		items: PAGE_ITEMS.map((item, index) => ({ item, isDone: isFull ? index < 8 : item === "phone" })),
		updatedAt: isFull ? ago(2) : null,
		infoConfirmedAt: isFull ? ago(2) : null,
		requests: isFull
			? [
					{
						id: id(30),
						kind: "location",
						status: "pending",
						before: { address: ADDRESS },
						after: { address: "東京都世田谷区三軒茶屋 1-0-0" },
						reason: "移転",
						rejectCode: null,
						createdAt: ago(1),
					},
				]
			: [],
	};
};
