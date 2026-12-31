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
	photo: {
		title: "料理の写真のイメージ。AI で生成したもので、実在の店舗・料理ではない",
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

const photo = (name: string, width: number, height: number, alt: string): Image => ({
	file: `photo-${name}.webp`,
	width,
	height,
	source: "photo",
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
	seatingBefore: screen("seating-before", 1200, 600, "T7に21時からの予約が入っている予約台帳"),
	seatingAfter: screen("seating-after", 1200, 600, "21時からの予約がT7からT4へ移動し、T7に4名の予約が入った予約台帳"),
	/*
	スマートフォンの表示では、画面の一部を、端末での文字の大きさのまま使う。撮影と、切り出す時に除く部分は、
	e2e-business/tests/lp-images.spec.ts に書いてある。
	*/
	ledgerRows: screen(
		"ledger-rows",
		1083,
		591,
		"予約台帳のタイムライン。T1は着席中、T2とT3は来店前の予約で、時刻の順に並んでいる",
	),
	ledgerList: screen(
		"ledger-list",
		840,
		567,
		"予約台帳のリスト。時刻の順に、お名前・人数・卓と、着席の操作が並んでいる",
	),
	/** 上が T7 の行、下が T4 の行 */
	seatingPart: screen("seating-part", 780, 312, "4名の予約がT7に入り、21時からの予約がT7からT4へ移動した予約台帳"),
	bookingPart: screen("booking-part", 702, 853, "予約の登録画面。19:00を選択すると、T7に配席することを表示している"),
	floor: screen("floor", 1006, 643, "予約台帳のフロア。4名の予約を登録した直後で、T5に配席したことを表示している"),
	booking: screen("booking", 1700, 1082, "予約の登録画面。4名・19時を選択すると、T7に配席することを表示している"),
	offline: screen("offline", 1700, 1018, "インターネットに接続されていない状態で、予約を仮予約として登録した予約台帳"),
	offlineCard: screen("offline-card", 584, 102, "4名・21時30分の予約に、仮予約と表示されている"),
	offlineRows: screen("offline-rows", 990, 549, "通信が切れている間の予約台帳。T7に、4名・17時の仮予約が入っている"),
	guestPage: screen("guest", 620, 1073, "お客様がスマートフォンで開く予約ページ。人数・日付・時刻を選択できる"),
	guestPart: screen("guest-part", 810, 547, "予約ページの一部。17時から21時までの時刻を選択できる"),
	dishes: app("dishes", 1000, 1252, "アプリ「なに食べよ」の画面。握り寿司、焼き鳥、ステーキ、パスタの写真が並んでいる"),
	/** スマートフォンの最初の画面。端末の地図の手前に、撮影したアプリの店舗の表示を拡大して重ねたもの */
	hero: app(
		"hero",
		1175,
		1400,
		"アプリ「なに食べよ」で、もつ鍋 湯けむりを、もつ鍋の写真・店舗名・価格帯で表示した画面",
	),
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
	/** スマートフォンの表示で使う部分 */
	chooseTime: app("choose-time", 858, 156, "アプリで選択した条件。渋谷駅・夜ごはん・友達と"),
	chooseDish: app("choose-dish", 516, 720, "アプリで、唐揚げの写真を表示し、料理を選択する画面"),
	/** 端末の地図の手前に、撮影したアプリの店舗の表示を拡大して重ねたもの */
	chooseStore: app(
		"choose-store",
		496,
		692,
		"アプリで、唐揚げを提供する近くの店舗を、地図と、酒場 灯りの写真・店舗名・価格帯で表示した画面",
	),
	listing: app("listing", 900, 671, "アプリの店舗の表示。焼き鳥 とまり木の、焼き鳥の写真・店舗名・価格帯"),
	dashimaki: photo("dashimaki", 1000, 1000, "だし巻き卵"),
	sushi: photo("sushi", 480, 853, "握り寿司"),
	nabe: photo("nabe", 720, 840, "鶏肉と野菜の鍋"),
} satisfies Record<string, Image>;
export type ImageName = keyof typeof IMAGES;
