/**
 * #2238 店舗向けサイトの画像（public/lp/）の一覧。ファイルを追加・削除した場合は、ここも変更する。
 * e2e-business/tests/lp-images.spec.ts が、この一覧とフォルダの中身を照合する。
 */
export const IMAGE_SOURCES = {
	person: {
		title: "Open Peeps（Pablo Stanley）の線画を組み合わせたもの",
		url: "https://www.openpeeps.com/",
		license: "CC0 1.0（表示の義務なし、商用利用・改変可）",
	},
	screen: {
		title: "予約台帳のデモ画面（/app/demo）と予約ページを撮影したもの。店舗・予約・お客様はすべて架空の見本",
		url: null,
		license: "自社",
	},
	app: {
		title: "アプリ「なに食べよ」の画面の見本。店舗は架空のもので、写真はイメージ",
		url: null,
		license: "自社",
	},
	brand: { title: "自社のロゴと、共有用の画像", url: null, license: "自社" },
} as const;
type Image = { file: string; width: number; height: number; source: keyof typeof IMAGE_SOURCES; alt?: string };

const person = (name: string, width: number, height: number): Image => ({
	file: `person-${name}.svg`,
	width,
	height,
	source: "person",
});
const screen = (name: string, width: number, height: number, alt: string): Image => ({
	file: `screen-${name}.webp`,
	width,
	height,
	source: "screen",
	alt,
});
const app = (name: string, width: number, height: number, alt: string): Image => ({
	file: `app-${name}.webp`,
	width,
	height,
	source: "app",
	alt,
});

export const IMAGES = {
	icon: { file: "icon.webp", width: 160, height: 160, source: "brand" },
	og: { file: "og.jpg", width: 1200, height: 630, source: "brand" },
	apron: person("apron", 805, 1260),
	chef: person("chef", 815, 1158),
	cook: person("cook", 805, 1143),
	copy: person("copy", 1018, 1130),
	copyOk: person("copyok", 1018, 1130),
	explain: person("explain", 738, 1111),
	guest: person("guest", 788, 1138),
	pocket: person("pocket", 1187, 1114),
	seat: person("seat", 1181, 1119),
	staff: person("staff", 888, 1108),
	tel: person("tel", 832, 1215),
	telOk: person("telok", 768, 1215),
	ledger: screen("ledger", 2240, 1556, "予約台帳のタイムライン。卓ごとに、時刻の順で予約が並んでいる"),
	ledgerSmall: screen("ledger-small", 1500, 1042, "予約台帳のタイムライン"),
	ledgerPart: screen("ledger-part", 800, 600, "予約台帳のタイムライン。卓ごとに予約が並んでいる"),
	seatingBefore: screen("seating-before", 1200, 600, "T7に21時からの予約が入っている予約台帳"),
	seatingAfter: screen("seating-after", 1200, 600, "21時からの予約がT7からT4へ移動し、T7に4名の予約が入った予約台帳"),
	booking: screen("booking", 1700, 1082, "予約の登録画面。4名・19時を選択すると、T7に配席することを表示している"),
	bookingPart: screen("booking-part", 942, 350, "人数と時刻を選択する欄。4名と19時を選択している"),
	bookingResult: screen("booking-result", 576, 142, "T7に配席します。19時から21時まで、120分"),
	offline: screen("offline", 1700, 1018, "インターネットに接続されていない状態で、予約を仮予約として登録した予約台帳"),
	offlineBar: screen("offline-bar", 1120, 146, "インターネットに接続されていません。未送信1件"),
	offlineRow: screen("offline-row", 1120, 206, "21時30分の予約に、仮予約と表示されている"),
	offlineCard: screen("offline-card", 584, 102, "4名・21時30分の予約に、仮予約と表示されている"),
	onlineNotice: screen("online-notice", 578, 104, "接続が回復し、1件を送信しました"),
	onlineRow: screen("online-row", 1120, 102, "21時30分の予約から、仮予約の表示が消えている"),
	guestPage: screen("guest", 620, 1073, "お客様がスマートフォンで開く予約ページ。人数・日付・時刻を選択できる"),
	dishes: app("dishes", 1000, 1252, "アプリ「なに食べよ」の画面。握り寿司、焼き鳥、ステーキ、パスタの写真が並んでいる"),
	search: app("search", 680, 1472, "アプリで、エリア・時間帯・同行者を選択する画面"),
	dish: app("dish", 680, 1472, "アプリで、焼き鳥の写真を表示し、料理を選択する画面"),
	map: app("map", 680, 1472, "アプリで、焼き鳥を提供する近くの店舗を、地図と料理の写真で表示した画面"),
	/** 掲載だけの店舗の表示。クーポンは予約台帳の機能のため、表示しない */
	mapListing: app(
		"map-listing",
		680,
		1472,
		"アプリで、焼き鳥を提供する近くの店舗を、地図・料理の写真・価格帯で表示した画面",
	),
} satisfies Record<string, Image>;
export type ImageName = keyof typeof IMAGES;
