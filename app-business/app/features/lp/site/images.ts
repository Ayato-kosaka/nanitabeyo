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
	seatingBefore: screen("seating-before", 1200, 600, "T7に21時からの予約が入っている予約台帳"),
	seatingAfter: screen("seating-after", 1200, 600, "21時からの予約がT7からT4へ移動し、T7に4名の予約が入った予約台帳"),
	/** 時刻の軸と、3 つの卓の行。定員の列と 18 時より前の時刻を除き、行の境目で切っている */
	ledgerRows: screen(
		"ledger-rows",
		842,
		490,
		"予約台帳のタイムライン。来店が遅れている予約はオレンジ色、着席中の予約は青色で、卓ごとに並んでいる",
	),
	ledgerList: screen("ledger-list", 600, 452, "予約台帳のリスト。時刻の順に、人数・卓・着席と退店の操作が並んでいる"),
	/** 上が T7 の行、下が T4 の行。それぞれ、対象の予約だけを切り出したもの */
	seatingPart: screen("seating-part", 480, 200, "4名の予約がT7に入り、21時からの予約がT7からT4へ移動した予約台帳"),
	/** 予約の登録の画面の、人数・時刻の部分と、自動配席の結果の部分 */
	bookingForm: screen("booking-form", 708, 446, "予約の登録画面。人数は4名、時刻は19:00を選択している"),
	bookingResult: screen("booking-result", 660, 126, "T7に配席します。19:00〜21:00（120分）"),
	booking: screen("booking", 1700, 1082, "予約の登録画面。4名・19時を選択すると、T7に配席することを表示している"),
	offline: screen("offline", 1700, 1018, "インターネットに接続されていない状態で、予約を仮予約として登録した予約台帳"),
	offlineBar: screen("offline-bar", 1120, 146, "インターネットに接続されていません。未送信1件"),
	offlineCard: screen("offline-card", 584, 102, "4名・21時30分の予約に、仮予約と表示されている"),
	offlineRows: screen("offline-rows", 640, 163, "予約台帳のT4の行に、4名・21時30分の仮予約が入っている"),
	guestPage: screen("guest", 620, 1073, "お客様がスマートフォンで開く予約ページ。人数・日付・時刻を選択できる"),
	/** 予約ページの、人数と夜の時刻の部分だけを切り出したもの */
	guestPart: screen("guest-part", 447, 316, "予約ページの一部。人数と、18時から19時までの時刻を選択できる"),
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
	/** スマートフォンの表示で使う、料理と店舗の表示の一部。文字を読める大きさで切り出したもの */
	chooseTime: app(
		"choose-time",
		680,
		231,
		"アプリの時間帯の選択。朝食・ランチ・夜ごはん・夜食から、夜ごはんを選択している",
	),
	chooseDish: app("choose-dish", 480, 698, "アプリで、鶏の唐揚げの写真と、ほかの5件の候補の料理を表示した画面"),
	chooseStore: app("choose-store", 480, 698, "アプリで、唐揚げを提供する近くの店舗を、地図と料理の写真で表示した画面"),
	/** 撮影したアプリの、店舗の表示の上半分 */
	listing: app("listing", 756, 544, "アプリの店舗の表示。焼き鳥 とまり木の、焼き鳥の写真・店舗名・価格帯"),
} satisfies Record<string, Image>;
export type ImageName = keyof typeof IMAGES;
