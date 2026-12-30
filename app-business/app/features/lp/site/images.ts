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
	ledger: screen("ledger", 2240, 1557, "予約台帳のタイムライン。卓ごとに、時刻の順で予約が並んでいる"),
	ledgerSmall: screen("ledger-small", 1500, 1043, "予約台帳のタイムライン"),
	ledgerPart: screen("ledger-part", 800, 583, "予約台帳のタイムライン。卓ごとに予約が並んでいる"),
	seatingBefore: screen("seating-before", 1200, 583, "T6に2名の予約が入っている予約台帳"),
	seatingAfter: screen("seating-after", 1200, 583, "2名の予約がT6からT3へ移動し、T6に4名の予約が入った予約台帳"),
	booking: screen("booking", 1700, 1082, "予約の登録画面。4名・19時を選択すると、T7に入ることを表示している"),
	bookingPart: screen("booking-part", 942, 347, "人数と時刻を選択する欄。4名と19時を選択している"),
	bookingResult: screen("booking-result", 864, 216, "T7に入ります。19時から21時まで、120分"),
	offline: screen("offline", 1700, 1018, "インターネットに接続されていない状態で、予約を仮受付として登録した予約台帳"),
	offlineBar: screen("offline-bar", 1120, 104, "インターネットに接続されていません。未送信1件"),
	offlineRow: screen("offline-row", 1120, 207, "21時30分の予約に、仮受付と表示されている"),
	offlineCard: screen("offline-card", 512, 102, "2名・21時30分の予約に、仮受付と表示されている"),
	onlineNotice: screen("online-notice", 618, 104, "接続が回復し、1件を送信しました"),
	onlineRow: screen("online-row", 1120, 103, "21時30分の予約から、仮受付の表示が消えている"),
	guestPage: screen("guest", 620, 1073, "お客様がスマートフォンで開く予約ページ。人数・日付・時刻を選択できる"),
	dishes: app("dishes", 1000, 1252, "アプリ「なに食べよ」の画面。握り寿司、焼き鳥、ステーキ、パスタの写真が並んでいる"),
	search: app("search", 680, 1472, "アプリで、エリア・時間帯・人数を選択する画面"),
	dish: app("dish", 680, 1472, "アプリで、焼き鳥の写真を表示し、料理を選択する画面"),
	map: app("map", 680, 1472, "アプリで、焼き鳥を提供する近くの店舗を、地図と料理の写真で表示した画面"),
} satisfies Record<string, Image>;
export type ImageName = keyof typeof IMAGES;
