/*
UI プレビュー（スクリーンショット）ハーネス — docs/design-guidelines.md §7 の道具

## 何のためのものか

UI を変更したら、**納品前に自分でレンダリングして自分の目でレビューする**ための撮影スクリプト。
実 API・実 DB・実地図・実画像を一切使わずに、Expo の web dev server だけで画面を撮る。

## 使い方

1. ダミー env で dev server を起動する（実バックエンドへは一切つながらない）

   cd app-expo && cat > .env <<'ENV'
   EXPO_PUBLIC_SUPABASE_URL=https://example.supabase.co
   EXPO_PUBLIC_SUPABASE_ANON_KEY=dummy-anon-key
   EXPO_PUBLIC_BACKEND_BASE_URL=http://localhost:9999
   EXPO_PUBLIC_DB_SCHEMA=dev
   EXPO_PUBLIC_NODE_ENV=development
   EXPO_PUBLIC_WEB_BASE_URL=http://localhost:4173
   EXPO_PUBLIC_CDN_PUBLIC_HOST=https://example.com
   EXPO_PUBLIC_GCS_STATIC_MASTER_DIR_PATH=static
   EXPO_PUBLIC_GOOGLE_MAPS_WEB_API_KEY=dummy
   ENV
   npx expo start --web --port 8081

   ⚠️ 撮り終えたら **app-expo/.env と app-expo/.expo を両方消すこと**。
   ⚠️ **«害は無い» は誤りだった（2026-09-24 実測）。** dev server は
   `.expo/types/router.d.ts`（expo-router のルート型）を作り直すが、これが
   **ルート一覧を取りこぼした形で残る**ことがあり、次の `pnpm --filter app-expo typecheck`
   が `app/s/[token].tsx` の `router.replace("/ja-JP")` で TS2345 になる。
   自分の変更のせいだと読み違える。`rm -rf app-expo/.expo` で直る。

2. このスクリプトを叩く（e2e-web の依存で動く）

   cd e2e-web && node scripts/ui-preview.mjs

   スクリーンショットは OUT_DIR（下の定数）に PNG で出る。撮りたい画面・状態は
   下の «撮影シナリオ» ブロックを編集して増やす。

## モックの要点（ここを外すと «Loading...» のまま止まる）

- **Supabase**: 匿名サインイン（/auth/v1/signup）へ偽セッションを返す。
  localStorage へのセッション注入では動かない（実測）
- **Google Maps**: `AppProvider.web.tsx` の LoadScript がアプリ全体を包んでおり、
  Maps JS API が読めないと画面全体が LoadScript の既定フォールバック «Loading...» で
  止まる。スタブ JS を返し、**最後に window.initMap() を呼ぶ**こと（LoadScript は
  callback=initMap を付けてくる）
- **バックエンド**: BaseResponse の封筒 `{ success, data }` を忘れない。
  ページングは 2 段（`{ success, data: { data, nextCursor, meta } }`）
*/
import { mkdirSync } from "node:fs";
import { chromium } from "@playwright/test";
const dir = process.env.UI_PREVIEW_OUT_DIR ?? "./ui-preview-shots";
mkdirSync(dir, { recursive: true });
const now = Math.floor(Date.now() / 1000);
// #1375 5 巡目: 「食べたを記録」はログインが要る（ゲストにはサインイン画面が出るのが正しい挙動）。
// 撮影用のセッションは **ログイン済み**にする。以前は is_anonymous: true で、
// eaten タブを撮ろうとするとサインイン画面しか撮れなかった
const user = {
	id: "00000000-0000-4000-8000-000000000001",
	aud: "authenticated",
	role: "authenticated",
	email: "preview@example.com",
	is_anonymous: false,
	app_metadata: { provider: "anonymous", providers: ["anonymous"] },
	user_metadata: {},
	identities: [],
	created_at: new Date().toISOString(),
	updated_at: new Date().toISOString(),
};
const session = {
	access_token: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ4IiwiZXhwIjo5OTk5OTk5OTk5fQ.x",
	token_type: "bearer",
	expires_in: 3600,
	expires_at: now + 3600,
	refresh_token: "r",
	user,
};

// 1x1 PNG (orange-ish) data
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
	"base64",
);

const pad2 = (v) => (v < 10 ? `0${v}` : String(v));
const d = new Date();
const ym = (n) => {
	const a = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, 15, 3));
	return a;
};
const iso = (n, day) => {
	const a = ym(n);
	return new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), day, 3)).toISOString();
};
// #1375 5 巡目: status を引数にした（緑=食べたい / 赤=食べた の内訳バッジを撮るため。
// 既定は従来どおり "eaten" なので、既存の呼び出しの見え方は変わらない）
// #1375（9 巡目）`provider` を渡すと «SNS から取り込んだ行» になる（一覧のロゴの確認用）。
// 既定は undefined なので、既存の呼び出しの見え方は変わらない
// #1774 `priceBand` を渡すと «価格帯の帯» が出る。渡さなければ null（＝何も描かない）。
// 既定は null なので、既存の呼び出しの見え方は変わらない
const item = (key, occurredAt, withMedia, cat = ["Q1", "ラーメン"], status = "eaten", provider, priceBand = null) => ({
	key,
	status,
	occurredAt,
	savedAt: status === "want" ? occurredAt : null,
	eatenAt: status === "eaten" ? occurredAt : null,
	restaurant: { id: "r-1", name: "醤油ラーメン一番", image_url: "https://img.example.invalid/r.jpg" },
	dish: {
		id: `dish-${key}`,
		category_id: cat[0],
		name: cat[1],
		reviewCount: 3,
		averageRating: 4.2,
		categoryImageUrl: "https://img.example.invalid/c.jpg",
		priceBand,
	},
	dishMedia: withMedia
		? {
				id: `dm-${key}`,
				thumbnailImageUrl: "https://img.example.invalid/t.jpg",
				mediaImageUrl: "https://img.example.invalid/m.jpg",
				mediaType: "image",
				render_type: provider ? "external_embed" : "stored",
				...(provider
					? {
							externalEmbed: {
								provider,
								externalContentId: "abc",
								canonicalUrl: "https://x/",
								embedStatus: "available",
								lastVerifiedAt: null,
							},
						}
					: {}),
			}
		: null,
	myReview: null,
	distanceMeters: null,
});
// this month: several days with records; last month: a few
const page1 = [
	// #1375 9 巡目: 先頭を «Instagram から取り込んだ行» にする（一覧のロゴがここに出る）
	// #1774 先頭に価格帯を持たせる。上下限のある «途中の刻み» の方（上限なしの帯は EMBED_ENTRY）。
	// ⚠️ 値は shared/utils/priceBand.ts の steps から取ること。JPY は
	//    [0, 500, 1000, 1500, 2000, 3000, 5000, 8000, 10000] で、単位は «円»（名前は Cents だが）。
	//    ここに steps に無い値を書くと、本番では出ない絵を撮ってしまう
	item("a", iso(0, 2), true, ["Q1", "ラーメン"], "eaten", "instagram", {
		minCents: 1000,
		maxCents: 1500,
		currencyCode: "JPY",
	}),
	item("b", iso(0, 5), true),
	item("b2", iso(0, 5), true),
	item("c", iso(0, 11), true),
	item("d", iso(0, 14), false),
	item("e", iso(0, 20), true),
	item("f", iso(1, 3), true),
	item("g", iso(1, 9), true),
	item("h", iso(1, 22), true),
	// #1375 5 巡目: 同じ日に «食べたい» と «食べた» が混ざる日を作る（日バッジが緑と赤に割れる）
	item("w1", iso(0, 5), true, ["Q1", "ラーメン"], "want"),
	item("w2", iso(0, 5), true, ["Q2", "寿司"], "want"),
	item("w3", iso(0, 11), true, ["Q3", "カレー"], "want"),
	item("w4", iso(0, 18), true, ["Q4", "うどん"], "want"),
	// #1375 4 巡目: 料理カテゴリー絞り込みの「もっと見る」を出すため 10 カテゴリー以上にする
	...[
		["Q2", "寿司"],
		["Q3", "カレー"],
		["Q4", "うどん"],
		["Q5", "そば"],
		["Q6", "天ぷら"],
		["Q7", "焼き鳥"],
		["Q8", "餃子"],
		["Q9", "パスタ"],
		["Q10", "ハンバーガー"],
		["Q11", "牛丼"],
	].map((cat, i) => item(`cat-${cat[0]}`, iso(0, 3 + (i % 20)), true, cat)),
];

// #1505 グループ投票の履歴一覧（自分が主催した投票だけ）。
// 「勝者が決まった行 / 未決の行 / 候補 4 件以上（+N）/ 候補 0 件 / 画像が読めない行」を
// 1 画面に並べ、**どの状態でも行の高さと左端が揃うこと**を目で見るための材料。
const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();
const cand = (name, host = "img.example.invalid") => ({
	displayName: name,
	imageUrl: `https://${host}/${encodeURIComponent(name)}.jpg`,
});
const groupVote = (o) => ({
	id: o.id,
	shareToken: `share-${o.id}`,
	hasVoted: o.hasVoted ?? false,
	candidateCount: o.candidateCount,
	candidatePreviews: o.candidatePreviews,
	participantCount: o.participantCount,
	winnerName: o.winnerName ?? null,
	createdAt: o.updatedAt,
	updatedAt: o.updatedAt,
});
const GROUP_VOTE_ITEMS = [
	// 勝者が決まっている（1 行目は料理名が太字。未投票ドットは出ない）
	groupVote({
		id: "decided",
		hasVoted: true,
		candidateCount: 3,
		participantCount: 5,
		winnerName: "八王子ラーメン",
		candidatePreviews: [cand("八王子ラーメン"), cand("寿司"), cand("カレー")],
		updatedAt: hoursAgo(50),
	}),
	// 未決 + 候補 6 件（+3 が出る）+ 自分は未投票（ドットが出る）
	groupVote({
		id: "undecided",
		candidateCount: 6,
		participantCount: 2,
		candidatePreviews: [cand("うどん"), cand("そば"), cand("天ぷら")],
		updatedAt: hoursAgo(5),
	}),
	// 画像が読めない行（img.broken.invalid はモックしていない）。同寸法のプレースホルダが残るはず
	groupVote({
		id: "broken-image",
		candidateCount: 2,
		participantCount: 0,
		candidatePreviews: [cand("焼き鳥", "img.broken.invalid"), cand("餃子", "img.broken.invalid")],
		updatedAt: hoursAgo(1),
	}),
	// 候補が 1 件も無い（全部削除された）行。左端が揃うか
	groupVote({
		id: "no-candidates",
		candidateCount: 0,
		participantCount: 0,
		candidatePreviews: [],
		updatedAt: hoursAgo(0.2),
	}),
	// 長い料理名（1 行に収まらない）で行が崩れないか
	groupVote({
		id: "long-name",
		hasVoted: true,
		candidateCount: 4,
		participantCount: 12,
		winnerName: "特製濃厚豚骨魚介つけ麺（全部のせ・大盛り）",
		candidatePreviews: [cand("つけ麺"), cand("ハンバーガー"), cand("パスタ")],
		updatedAt: hoursAgo(24 * 40),
	}),
];
let groupVoteItems = GROUP_VOTE_ITEMS;

const LONG_CAPTION = [
	"濃口醤油とラードを効かせた八王子ラーメン！半熟味玉を添えた中華そば",
	"【中華そば専門店 八王子ラーメンよしだ】",
	"東京都八王子市にある「中華そば専門店 八王子ラーメンよしだ」へ撮影に伺いました。",
	"■店舗情報",
	"🏠 店名：中華そば専門店 八王子ラーメンよしだ",
	"📍 住所：東京都八王子市東町1-3",
	"⏰ 営業時間：11:00〜翌2:00",
	"■ご紹介したメニュー",
	"・中華そば：800円（税込）",
].join("\n");
// #1375 4巡目: 取り込んだリール（render_type='external_embed'）の再生確認用エントリ
const EMBED_ENTRY = {
	restaurant: {
		id: "r-embed",
		name: "中華そば専門店 八王子ラーメンよしだ",
		name_language_code: "ja",
		image_url: "https://img.example.invalid/r.jpg",
		image_path: null,
		google_place_id: "place_embed",
		created_at: "2026-08-01T00:00:00Z",
		latitude: 35.6577,
		longitude: 139.341,
		location: null,
		address_components: null,
		plus_code: null,
	},
	dish: {
		id: "dish-embed",
		name: "ラーメン",
		// #1774 価格帯の帯を撮るため。maxCents: null = 最上位の «上限なし» の帯
		// （ここを 0 や MAX_SAFE_INTEGER で埋めると «9007199254740991円» と描かれる）
		// 10000 は JPY の最上位の刻み（shared/utils/priceBand.ts の steps の末尾）
		priceBand: { minCents: 10000, maxCents: null, currencyCode: "JPY" },
		restaurant_id: "r-embed",
		category_id: "Q1",
		created_at: "2026-08-01T00:00:00Z",
		updated_at: "2026-08-01T00:00:00Z",
		lock_no: 1,
		reviewCount: 0,
		averageRating: 0,
	},
	dish_media: {
		id: "media-embed-1",
		dish_id: "dish-embed",
		media_path: null,
		thumbnail_path: "",
		media_type: "image",
		user_id: null,
		lock_no: 1,
		created_at: "2026-08-01T00:00:00Z",
		updated_at: "2026-08-01T00:00:00Z",
		media_processing_status: "completed",
		thumbnail_processing_status: "completed",
		render_type: "external_embed",
		// #1375 10 巡目: «食べたい» «食べた» の両方が押してある状態を撮る（オレンジ塗りの確認）
		isSaved: true,
		isLiked: false,
		likeCount: 0,
		isMine: false,
		isEaten: true,
		mediaUrl: null,
		thumbnailImageUrl: "https://img.example.invalid/t.jpg",
		video_duration_ms: null,
		externalEmbed: {
			provider: "instagram",
			externalContentId: "DZnIRziT70s",
			canonicalUrl: "https://www.instagram.com/reel/DZnIRziT70s/",
			embedStatus: "available",
			lastVerifiedAt: null,
			thumbnailUrl: "https://img.example.invalid/t.jpg",
		},
	},
	dish_reviews: [],
};

let resolveResponse = {
	status: "ok",
	reason: "resolved",
	source: {
		provider: "instagram",
		externalContentId: "DZFdePPzzLI",
		canonicalUrl: "https://www.instagram.com/reel/DZFdePPzzLI/",
		mediaIndex: null,
	},
	metadata: {
		title: LONG_CAPTION,
		authorName: "umaguru.tokyo",
		authorUrl: null,
		thumbnailUrl: null,
		extractedTexts: [],
	},
	candidates: {
		dishCategories: [
			{ dishCategoryId: "Q177", labelEn: "Ramen", labels: { ja: "ラーメン" } },
			{ dishCategoryId: "Q188", labelEn: "Miso ramen", labels: { ja: "味噌ラーメン" } },
		],
		restaurants: [
			{ restaurantId: "r-1", name: "麺屋 いちばん 本店" },
			{ restaurantId: "r-2", name: "らーめん 大和" },
		],
	},
	prefill: { dishCategoryId: "Q188", restaurantId: null },
	restaurantSearch: { performed: true, reason: "searched", scannedCount: 12 },
};

/*
#1834【チーム指摘】「読み取れたのか、読み取れてないのかよく分からんかった」。

**取りに行って失敗した**（Instagram のレート制限で 302 が返る。本番で実際に起きている）
状態のレスポンス。«取れたが手がかりゼロ» と文言が分かれていることを目で確かめるために撮る。
*/
const RESOLVE_FETCH_FAILED = {
	status: "unknown",
	reason: "metadata_fetch_failed",
	source: {
		provider: "instagram",
		externalContentId: "DAlEDrCv9wN",
		canonicalUrl: "https://www.instagram.com/reel/DAlEDrCv9wN/",
		mediaIndex: null,
	},
	metadata: {
		title: null,
		description: null,
		authorName: null,
		authorUrl: null,
		thumbnailUrl: null,
		extractedTexts: [],
	},
	candidates: { dishCategories: [], restaurants: [] },
	prefill: { dishCategoryId: null, restaurantId: null },
	restaurantSearch: { performed: false, reason: "no_extracted_text", scannedCount: 0 },
};

/*
#1918 **取れたが手がかりがゼロだった**（`status: ok` で候補ゼロ）状態。

Instagram はサーバ側にメタデータ取得手段が無いため、**これは異常系ではなく主要経路**である。
②③ を «読み取り結果 → 手入力» の並びへ組み替えるにあたり、
«候補が 1 つも無いのに «読み取った◯◯を確認» と出ていないか» をここで目視する。
*/
const RESOLVE_NO_CANDIDATES = {
	status: "ok",
	reason: "resolved",
	source: {
		provider: "instagram",
		externalContentId: "DJWtHU4Ta0v",
		canonicalUrl: "https://www.instagram.com/reel/DJWtHU4Ta0v/",
		mediaIndex: null,
	},
	metadata: {
		title: "今日のごはん🍚 #おうちごはん",
		description: null,
		authorName: "example.gurume",
		authorUrl: null,
		thumbnailUrl: null,
		extractedTexts: [],
	},
	candidates: { dishCategories: [], restaurants: [] },
	prefill: { dishCategoryId: null, restaurantId: null },
	restaurantSearch: { performed: true, reason: "searched", scannedCount: 8 },
};

// Google Maps JS API のスタブ。LoadScript がアプリ全体を包んでおり、
// これが読めないと画面全体が «Loading...» のまま止まる
const MAPS_STUB = `
(function(){
  function F(){ return this; }
  function mk(){ return new Proxy(function(){}, { get: () => mk(), apply: () => mk(), construct: () => mk() }); }
  const ev = { addListener: () => ({ remove(){} }), addListenerOnce: () => ({ remove(){} }), removeListener(){}, trigger(){} };
  class MVCObject { addListener(){ return { remove(){} }; } set(){} get(){} setValues(){} bindTo(){} }
  class GMap extends MVCObject { constructor(el){ this.el = el; } setOptions(){} setCenter(){} setZoom(){} getZoom(){ return 12; } panTo(){} getBounds(){ return null; } getCenter(){ return { lat: () => 35.68, lng: () => 139.76 }; } fitBounds(){} getDiv(){ return this.el; } controls = [[],[],[],[],[],[],[],[],[],[],[],[],[],[]]; data = { addListener(){ return { remove(){} }; }, setStyle(){} }; }
  class Marker extends MVCObject { setMap(){} setPosition(){} setIcon(){} setZIndex(){} }
  window.google = { maps: {
    Map: GMap, Marker, InfoWindow: F, LatLng: function(a,b){ return { lat: () => a, lng: () => b }; },
    LatLngBounds: function(){ return { extend(){}, getNorthEast(){ return { lat:()=>36, lng:()=>140 }; }, getSouthWest(){ return { lat:()=>35, lng:()=>139 }; } }; },
    Size: function(){}, Point: function(){}, event: ev, ControlPosition: {}, MapTypeId: { ROADMAP: "roadmap" },
    Animation: {}, SymbolPath: {}, MVCObject,
    marker: { AdvancedMarkerElement: F },
    places: { Autocomplete: F, AutocompleteService: F, PlacesService: F, PlacesServiceStatus: { OK: "OK" } },
    OverlayView: class extends MVCObject { setMap(){} getPanes(){ return { overlayMouseTarget: document.createElement("div") }; } getProjection(){ return { fromLatLngToDivPixel: () => ({ x: 0, y: 0 }) }; } },
  } };
  if (typeof window.initMap === 'function') window.initMap();
  if (typeof window.__googleMapsCallback === 'function') window.__googleMapsCallback();
})();
`;
const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const context = await browser.newContext({
	viewport: { width: 390, height: 844 },
	deviceScaleFactor: 2,
	locale: "ja-JP",
});
// 匿名サインイン（/auth/v1/signup）を成功させる。セッション注入より確実
await context.route("**/example.supabase.co/**", (r) => {
	const u = r.request().url();
	if (u.includes("/auth/v1/user")) return r.fulfill({ json: user });
	return r.fulfill({ json: session });
});
await context.route("**/maps.googleapis.com/**", (r) => {
	if (r.request().url().includes("/maps/api/js"))
		return r.fulfill({ contentType: "application/javascript", body: MAPS_STUB });
	return r.fulfill({ json: {} });
});
await context.route("**/img.example.invalid/**", (r) => r.fulfill({ contentType: "image/png", body: PNG }));
// ⚠️ このサンドボックスのプロキシは Chromium→instagram.com を遮断する（実測 ERR_CONNECTION_RESET。
// curl では届くのでアプリ側の問題ではない）。埋め込み «ページ» をスタブし、
// iframe の生成・サイズ・重なり順（本アプリ側の責務）だけを目視検証する
await context.route("**/www.instagram.com/**", (r) =>
	r.fulfill({
		contentType: "text/html",
		// #1375（案 A）**実物の Instagram `/embed/` と同じ «積み方» にしてあるスタブ。**
		// 実機 Detox の動画のコマを実測した内訳（セル幅 320 のとき）を再現している:
		//   ヘッダ帯 17px 相当（幅の 5.3%）→ 写真（幅いっぱいの正方形〜4:5）→ いいね欄・コメント欄・白帯。
		// 切り取り（features/dishMedia/embedCrop.ts）が効いているかは、
		// **この白い部分が 1px も見えないこと**で判定する。中央に置いた「▶」は
		// Instagram 自前の再生ボタンの位置を表す（こちらの再生ボタンと重なっていないかの確認用）
		body: `<html><body style="margin:0;background:#fff;font-family:sans-serif"><div style="height:5.3vw;background:#fff;border-bottom:1px solid #dbdbdb;display:flex;align-items:center;gap:6px;padding:0 8px;box-sizing:border-box"><div style="width:3.5vw;height:3.5vw;border-radius:50%;background:#E1306C"></div><div style="font-size:2.2vw;color:#262626">msg.eatokyo</div><div style="margin-left:auto;font-size:2vw;color:#0095f6">Instagramで表示</div></div><div style="width:100vw;height:100vw;background:linear-gradient(160deg,#8B2E1F,#D9531E 45%,#7A2414);position:relative"><div style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:16vw;height:16vw;border-radius:50%;background:rgba(0,0,0,.45);color:#fff;display:flex;align-items:center;justify-content:center;font-size:7vw">&#9654;</div></div><div style="padding:8px;background:#fff"><div style="font-size:3vw;color:#262626">&#9825; &#9836; &#8599;</div><div style="font-size:2.4vw;font-weight:700;margin-top:6px">いいね！169,527件</div><div style="font-size:2.4vw;color:#8e8e8e;margin-top:6px">コメントを追加…</div><div style="height:30vh;background:#fff"></div></div></body></html>`,
	}),
);
await context.route("**/localhost:9999/**", (r) => {
	const u = new URL(r.request().url());
	const p = u.pathname;
	const env = (data) => r.fulfill({ json: { success: true, data } });
	if (p.endsWith("/health")) return env({ status: "ok" });
	if (p.endsWith("/v1/users/me/dishes"))
		return env({ data: page1, nextCursor: null, meta: { oldestOccurredAt: iso(1, 1) } });
	// #1505 グループ投票の履歴一覧。空状態も撮れるよう、返す配列は下のシナリオから差し替える
	if (p.endsWith("/v1/users/me/dish-category-group-votes")) return env({ data: groupVoteItems, nextCursor: null });
	// #1375 5 巡目: Map ビューの下帯（店名 + 食べたい / 食べたの内訳バッジ + 凡例）を撮るため
	if (p.endsWith("/v1/users/me/dishes/map-pins"))
		return env({
			data: [
				{
					restaurant: {
						id: "r-1",
						name: "醤油ラーメン一番",
						image_url: "https://img.example.invalid/r.jpg",
						location: { latitude: 35.68, longitude: 139.76 },
						latitude: 35.68,
						longitude: 139.76,
					},
					counts: { want: 2, eaten: 3 },
					latestOccurredAt: iso(0, 20),
					representativeThumbnailUrl: "https://img.example.invalid/t.jpg",
				},
				{
					restaurant: {
						id: "r-2",
						name: "寿司処 まえだ",
						image_url: null,
						location: { latitude: 35.69, longitude: 139.77 },
						latitude: 35.69,
						longitude: 139.77,
					},
					counts: { want: 1, eaten: 0 },
					latestOccurredAt: iso(0, 14),
					representativeThumbnailUrl: null,
				},
				{
					restaurant: {
						id: "r-3",
						name: "カレーの店 ボンベイ",
						image_url: "https://img.example.invalid/r.jpg",
						location: { latitude: 35.67, longitude: 139.75 },
						latitude: 35.67,
						longitude: 139.75,
					},
					counts: { want: 0, eaten: 4 },
					latestOccurredAt: iso(0, 11),
					representativeThumbnailUrl: "https://img.example.invalid/t.jpg",
				},
			],
			truncated: false,
		});
	if (p.endsWith("/v1/dish-media/imports/resolve")) return env(resolveResponse);
	if (p.endsWith("/v1/dish-media") && u.searchParams.has("ids")) {
		// 要求された id を echo する（id が食い違うとフィード側の突き合わせで 0 件になる）
		const ids = (u.searchParams.get("ids") ?? "").split(",").filter(Boolean);
		return env({
			items: ids.map((id) => ({ ...EMBED_ENTRY, dish_media: { ...EMBED_ENTRY.dish_media, id } })),
			notFound: [],
		});
	}
	// #1375 5 巡目: 食べたを記録タブの店名検索と «このお店の写真から選ぶ»
	if (p.endsWith("/v1/restaurants/search"))
		return env([
			{
				restaurant: { id: "r-1", name: "醤油ラーメン一番", imageUrls: { sm: "https://img.example.invalid/r.jpg" } },
				meta: { averageRating: 4.2, reviewCount: 12 },
			},
			{
				restaurant: { id: "r-2", name: "らーめん 大和", imageUrls: { sm: "https://img.example.invalid/r.jpg" } },
				meta: { averageRating: 3.9, reviewCount: 4 },
			},
		]);
	// #1264 «投稿が 1 件も無い店» を撮るための口。本番の自社 UGC は 90 日で 21 件しか無く、
	//       ほとんどの店がこちら側である。`r-empty` のときだけ空で返す
	if (/\/v1\/restaurants\/r-empty\/dish-media$/.test(p)) return env({ data: [], nextCursor: null });
	if (/\/v1\/restaurants\/[^/]+\/dish-media$/.test(p))
		return env({
			data: [1, 2, 3, 4].map((n) => ({
				restaurant: { id: "r-1", name: "醤油ラーメン一番" },
				dish: {
					id: `dish-${n}`,
					category_id: `cat-${n}`,
					name: ["味玉ラーメン", "つけ麺", "チャーシュー丼", "餃子"][n - 1],
					reviewCount: n,
					averageRating: 4,
				},
				dish_media: {
					id: `dm-${n}`,
					isMine: false,
					isSaved: false,
					isLiked: false,
					likeCount: 0,
					mediaUrl: "https://img.example.invalid/m.jpg",
					thumbnailImageUrl: "https://img.example.invalid/t.jpg",
					media_type: "image",
				},
				dish_reviews: [],
			})),
			nextCursor: null,
		});
	// #2404 店舗詳細の «この店の料理»。`r-empty` は料理が 1 品も無い店
	if (/\/v1\/restaurants\/[^/]+\/dishes$/.test(p))
		return env({
			cards: p.includes("/r-empty/")
				? []
				: ["味玉ラーメン", "つけ麺", "チャーシュー丼", "餃子"].map((name, n) => ({
						id: `card-${n}`,
						type: "posts",
						menuItemId: null,
						dishId: `dish-${n}`,
						dishCategoryId: `cat-${n}`,
						name,
						price: null,
						rating: { average: 4, count: n + 1 },
						cover: {
							dishMediaId: `dm-${n + 1}`,
							thumbnailUrl: "https://img.example.invalid/t.jpg",
							isVideo: false,
							origin: "guest",
							isSponsored: false,
						},
						mediaCount: n + 1,
						servingSlots: [],
						isDrink: false,
						isSoldOut: false,
						soldOutSlots: [],
					})),
			priceList: [],
			filters: [],
		});
	// #1666 店舗詳細の «営業時間» 欄。
	// ⚠️ `/v1/restaurants/:id` より **先に** 判定すること（後ろに置くと :id 側が先に当たる）。
	// 火曜だけ 2 コマ、金曜は日またぎ、水曜は行を持たせない（= 定休として描かれる）。
	if (/\/v1\/restaurants\/[^/]+\/opening-hours$/.test(p))
		return env({
			days: [
				{ dayOfWeek: 0, spans: [{ opensAt: "11:00", closesAt: "20:00", crossesMidnight: false }] },
				{ dayOfWeek: 1, spans: [{ opensAt: "11:00", closesAt: "14:00", crossesMidnight: false }] },
				{
					dayOfWeek: 2,
					spans: [
						{ opensAt: "11:00", closesAt: "14:00", crossesMidnight: false },
						{ opensAt: "17:00", closesAt: "21:00", crossesMidnight: false },
					],
				},
				{ dayOfWeek: 3, spans: [] },
				{ dayOfWeek: 4, spans: [{ opensAt: "11:00", closesAt: "14:00", crossesMidnight: false }] },
				{ dayOfWeek: 5, spans: [{ opensAt: "18:00", closesAt: "02:00", crossesMidnight: true }] },
				{ dayOfWeek: 6, spans: [{ opensAt: "11:00", closesAt: "20:00", crossesMidnight: false }] },
			],
			sources: ["official_site", "osm"],
			fetchedAt: "2026-09-06T13:25:55.000Z",
		});
	// #2194 店舗詳細の «住所・電話・SNS»。`r-empty` は «何も分からない店» を撮るための口
	if (/\/v1\/restaurants\/r-empty\/profile$/.test(p))
		return env({ address: null, phone: null, links: [], mapCenter: { lat: 35.6595, lng: 139.7005 } });
	if (/\/v1\/restaurants\/[^/]+\/profile$/.test(p))
		return env({
			address: "東京都渋谷区神南1-2-3",
			phone: { e164: "+81300000000", display: "03-0000-0000" },
			links: [{ kind: "instagram", url: "https://www.instagram.com/example/" }],
			mapCenter: { lat: 35.6595, lng: 139.7005 },
		});
	// 地図の埋め込み。中身は Google なので、ここでは場所だけ取る
	if (p.endsWith("/v1/maps/embed-token")) return env({ token: "preview" });
	if (p.endsWith("/v1/maps/embed"))
		return r.fulfill({ contentType: "text/html", body: '<body style="margin:0;background:#dfe7ea"></body>' });
	// #1671 新規店舗の確認ページの下読み（保存しない）
	if (p.endsWith("/v1/restaurants/draft"))
		return env({
			draft: {
				googlePlaceId: "ChIJpreview1",
				name: "醤油ラーメン一番 渋谷店",
				nameLanguageCode: "ja",
				latitude: 35.6595,
				longitude: 139.7005,
				addressComponents: [],
				address: "東京都渋谷区神南1-2-3",
				countryCode: "JP",
				countryName: "日本",
			},
			draftToken: "rdt1.preview.token",
		});
	// ⚠️ **`/v1/restaurants/:id` は «/v1/restaurants/ の下の 1 階層» を全部拾う。**
	//    `…/draft` のような **決め打ちのサブパスは、必ずこれより先に**判定すること
	//    （メソッドを見ていないので POST /v1/restaurants/draft もこの正規表現に当たる）。
	//    実際 2026-09-24 に draft がこれに飲まれており、確認ページは下読みに失敗して
	//    `router.back()` で戻るため、**撮れていたのは 1 つ前の画面だった**。
	//    `…/opening-hours` `…/dish-media` も同じ理由で上に置いてある。
	// 店舗詳細を URL 直リンクで開いたとき（ストアのキャッシュが無い経路）
	//
	// ⚠️ **`id` は URL の id をそのまま返すこと。** 固定値を返していたため、
	//    `/restaurant/r-empty` を開いても画面が `restaurant.id = "r-1"` を掴み、
	//    一覧は `r-1` の投稿を引いていた（2026-09-24 に実測）。
	//    «別の店を開いたのに同じ店の中身が出る» ので、空の面が撮れない。
	if (/\/v1\/restaurants\/[^/]+$/.test(p))
		return env({
			restaurant: {
				id: p.split("/").pop(),
				name: "醤油ラーメン一番",
				google_place_id: "ChIJpreview1",
				latitude: 35.6595,
				longitude: 139.7005,
				imageUrls: { sm: "https://img.example.invalid/r.jpg", md: "https://img.example.invalid/r.jpg" },
			},
			meta: { reviewCount: 12, averageRating: 4.2, totalCents: 0, maxEndDate: null },
		});
	// #1933 «この情報が違う» の受付。受付番号だけを返す（画面はこれで «受け付けました» へ進む）
	if (p.endsWith("/v1/restaurant-reports"))
		return env({ reportId: "00000000-0000-4000-8000-0000000009aa", status: "pending", alreadyReported: false });
	if (p.includes("/v1/logs")) return env({});
	return env({});
});
const page = await context.newPage();
page.on("pageerror", (e) => console.log("PAGEERR:", String(e).slice(0, 200)));

const shot = async (name) => {
	await page.screenshot({ path: `${dir}/${name}.png` });
	console.log("shot", name);
};
const goto = async (path) => {
	await page.goto("http://localhost:8081" + path, { waitUntil: "domcontentloaded", timeout: 180000 });
};

// ─── 撮影シナリオ（撮りたい画面・状態はここへ足す） ───

// 0. my-dishes のチュートリアル（#1375 5 巡目: 初見の人へ画面の使い方を指す）
// ⚠️ 初回起動でしか自動で開かないので、**一番最初に**撮ること
await goto("/ja-JP/my-dishes");
await page
	.getByTestId("my-dishes-tutorial-overlay")
	.first()
	.waitFor({ timeout: 60000 })
	.catch((e) => console.log("tutorial wait:", e.message));
await page.waitForTimeout(1500);
await shot("tutorial-1-views");
for (const step of ["2-openFeed", "3-add", "4-filter"]) {
	await page
		.getByTestId("my-dishes-tutorial-next")
		.click()
		.catch((e) => console.log("next:", e.message));
	await page.waitForTimeout(1200);
	await shot(`tutorial-${step}`);
}
await page
	.getByTestId("my-dishes-tutorial-finish")
	.click()
	.catch((e) => console.log("finish:", e.message));
await page.waitForTimeout(800);

// 0b. 一覧（3 列グリッド）。#1375 5 巡目デザインレビュー #2/#9 でタイルの密度を落とし、
// 「食べたを記録」を «全幅の赤いピル» から «内容幅の半透明黒» へ変えた結果を確かめる
await page.waitForTimeout(2000);
await shot("list-grid");
// want タイル（「食べたを記録」の CTA が出るのは want だけ）まで送る
await page.mouse.wheel(0, 900);
await page.waitForTimeout(1200);
await shot("list-grid-want");

// 1. calendar
await goto("/ja-JP/my-dishes?view=calendar");
await page
	.getByTestId("my-dishes-calendar-list")
	.waitFor({ timeout: 120000 })
	.catch((e) => console.log("calendar wait:", e.message));
await page.waitForTimeout(3000);
await shot("calendar");
// 1b. calendar の最下部（凡例）
await page
	.getByTestId("my-dishes-calendar-legend")
	.first()
	.waitFor({ timeout: 30000 })
	.catch((e) => console.log("legend wait:", e.message));
await shot("calendar-legend");

// 1c. map（下帯の店名 + 緑/赤の内訳 + 凡例）
await goto("/ja-JP/my-dishes?view=map");
await page
	.getByTestId("my-dishes-map-sheet")
	.first()
	.waitFor({ timeout: 120000 })
	.catch((e) => console.log("map sheet wait:", e.message));
await page.waitForTimeout(2500);
await shot("map-sheet");

// 2. filters（先に一覧を訪れて store を満たす。カテゴリー候補は一覧のキャッシュから数える。
// ⚠️ goto() はフルリロードで store が消えるので、フィルタへは **画面内のボタンから** 遷移する）
await goto("/ja-JP/my-dishes");
await page.waitForTimeout(3000);
await page
	.getByTestId("my-dishes-filter-button")
	.click()
	.catch((e) => console.log("filter-btn:", e.message));
await page.waitForTimeout(1500);
await page
	.getByTestId("my-dishes-filter-screen")
	.first()
	.waitFor({ timeout: 120000 })
	.catch((e) => console.log("filters wait:", e.message));
await page.waitForTimeout(2000);
await shot("filters-default");
// #1375 4 巡目: カテゴリー「もっと見る」を開く
await page
	.getByTestId("my-dishes-filter-category-show-all")
	.click()
	.catch((e) => console.log("show-all:", e.message));
await page.waitForTimeout(400);
await shot("filters-categories-expanded");
// select 条件を選ぶ to reveal axes
await page
	.getByTestId("my-dishes-filter-sort--featureScore")
	.click()
	.catch((e) => console.log(e.message));
await page.waitForTimeout(500);
await shot("filters-feature-axes");
await page
	.getByTestId("my-dishes-filter-axis-time-slot")
	.click()
	.catch((e) => console.log(e.message));
await page.waitForTimeout(500);
await shot("filters-axis-open");
// #1375 4 巡目: 値を選ぶとプルダウンが閉じる（確定の見た目）
await page
	.getByTestId("my-dishes-filter-axis-time-slot-dinner")
	.click()
	.catch((e) => console.log("dinner:", e.message));
await page.waitForTimeout(500);
await shot("filters-axis-closed-after-select");

// 3. sns-import initial
await goto("/ja-JP/add-record");
await page
	.getByTestId("sns-import-screen")
	.waitFor({ timeout: 120000 })
	.catch((e) => console.log("sns wait:", e.message));
await page.waitForTimeout(2000);
await shot("sns-import-initial");
// paste + resolve
await page.getByTestId("sns-import-url-input").fill("https://www.tiktok.com/@a/video/7412345678901234567");
await page.getByTestId("sns-import-resolve-button").click();
await page.waitForTimeout(2500);
await shot("sns-import-resolved-top");
// #1375 4 巡目: キャプション「もっと見る」で全文を開く
await page
	.getByTestId("sns-import-caption-toggle")
	.click()
	.catch((e) => console.log("caption:", e.message));
await page.waitForTimeout(500);
await shot("sns-import-caption-expanded");
await page.mouse.wheel(0, 600);
await page.waitForTimeout(800);
await shot("sns-import-resolved-bottom");

// 3a. #1834 取りに行って失敗した状態（«読み取れなかった» と «情報が無かった» の書き分け）
// #1918 候補ゼロ（主要経路）。手入力欄が «逃げ道» として説明されているかを見る
resolveResponse = RESOLVE_NO_CANDIDATES;
await goto("/ja-JP/add-record");
await page
	.getByTestId("sns-import-screen")
	.waitFor({ timeout: 120000 })
	.catch((e) => console.log("sns wait:", e.message));
await page.waitForTimeout(2000);
await page.getByTestId("sns-import-url-input").fill("https://www.instagram.com/reel/DJWtHU4Ta0v/");
await page.getByTestId("sns-import-resolve-button").click();
await page.waitForTimeout(2500);
await shot("sns-import-no-candidates");

resolveResponse = RESOLVE_FETCH_FAILED;
await goto("/ja-JP/add-record");
await page
	.getByTestId("sns-import-screen")
	.waitFor({ timeout: 120000 })
	.catch((e) => console.log("sns wait:", e.message));
await page.waitForTimeout(2000);
await page.getByTestId("sns-import-url-input").fill("https://www.instagram.com/reel/DAlEDrCv9wN/");
await page.getByTestId("sns-import-resolve-button").click();
await page.waitForTimeout(2500);
await shot("sns-import-fetch-failed");

// 3b. 食べたを記録タブ（#1375 5 巡目: 店選択の統一 + メディアの選び方）
await goto("/ja-JP/add-record");
await page
	.getByTestId("sns-import-screen")
	.waitFor({ timeout: 120000 })
	.catch((e) => console.log("sns wait:", e.message));
await page.waitForTimeout(1500);
await page
	.getByTestId("sns-import-tab-eaten")
	.click()
	.catch((e) => console.log("eaten tab:", e.message));
await page.waitForTimeout(1200);
await shot("eaten-pick-restaurant");
// 店名検索で 1 件選ぶ（restaurants/search をスタブしてある）
await page
	.getByTestId("sns-import-eaten-restaurant-search-input")
	.fill("ラーメン")
	.catch((e) => console.log("eaten search:", e.message));
await page.waitForTimeout(1200);
await page
	.getByTestId("sns-import-eaten-restaurant-search-result-0")
	.click()
	.catch((e) => console.log("eaten result:", e.message));
await page.waitForTimeout(2500);
await shot("eaten-media-step");

// 4. 取り込んだリールの再生（external_embed → web は iframe）。
// 実ユーザー経路: カレンダー → 日付タップ → フィード（client-side 遷移で store を保つ）
await goto("/ja-JP/my-dishes?view=calendar");
await page
	.getByTestId("my-dishes-calendar-list")
	.waitFor({ timeout: 120000 })
	.catch((e) => console.log("cal wait:", e.message));
await page.waitForTimeout(2500);
await page
	.getByTestId("my-dishes-calendar-day")
	.first()
	.click()
	.catch((e) => console.log("day click:", e.message));
await page.waitForTimeout(5000);
const iframeCount = await page.locator("iframe").count();
console.log("embed iframes:", iframeCount);
await shot("embed-feed");
await page.waitForTimeout(4000);
await shot("embed-feed-loaded");

// 5. #1505 グループ投票の履歴一覧（行の再設計 / 空状態）
groupVoteItems = GROUP_VOTE_ITEMS;
await goto("/ja-JP/profile/dish-category-group-votes");
await page
	.getByTestId("me-dish-category-group-votes-item")
	.first()
	.waitFor({ timeout: 120000 })
	.catch((e) => console.log("group-votes wait:", e.message));
await page.waitForTimeout(2500);
await shot("group-votes-list");

groupVoteItems = [];
await goto("/ja-JP/profile/dish-category-group-votes");
await page
	.getByTestId("me-dish-category-group-votes-empty-state")
	.waitFor({ timeout: 120000 })
	.catch((e) => console.log("group-votes empty wait:", e.message));
await page.waitForTimeout(1500);
await shot("group-votes-empty");

// 6. #1671 新規店舗の確認ページ（ダイアログではなくページ / 店名・場所・住所・国）
await goto("/ja-JP/my-dishes/confirm-restaurant?googlePlaceId=ChIJpreview1");
await page
	.getByTestId("confirm-restaurant-name")
	.waitFor({ timeout: 120000 })
	.catch((e) => console.log("confirm wait:", e.message));
await page.waitForTimeout(2500);
await shot("confirm-restaurant");

// 店名を直した状態（«確認して直せる» ことが分かる絵）
await page
	.getByTestId("confirm-restaurant-name")
	.fill("醤油ラーメン一番")
	.catch((e) => console.log("fill:", e.message));
await page.waitForTimeout(800);
await shot("confirm-restaurant-edited");

// 7. #1666 店舗詳細の «営業時間»（通常の 1 週間 / 出所 / 取得日）
//    ⚠️ «営業中» のバッジは出ないのが正しい（判定が JST 固定で、海外の店では嘘になる）
await goto("/ja-JP/restaurant/r-1");
await page
	.getByTestId("restaurant-opening-hours")
	.waitFor({ timeout: 120000 })
	.catch((e) => console.log("opening-hours wait:", e.message));
// 1 週間分は、1 行の要約を押すと開く
await page.getByTestId("restaurant-opening-hours-toggle").click();
await page.waitForTimeout(1500);
await shot("restaurant-opening-hours");

// 8. #1933 «この情報が違う» の報告シート（入口 → 項目を選ぶ → 値を入れる → 受付）
//    ⚠️ 撮るのは «入口が押せること» と «送ったあと画面が «受け付けました» で止まること»。
//       店の情報がその場で変わらない（受け入れ条件 5）のは、この 4 枚を並べれば目で分かる
await page
	.getByTestId("restaurant-detail-report-button")
	.click()
	.catch((e) => console.log("report open:", e.message));
await page.waitForTimeout(900);
await shot("restaurant-report-1-fields");

// 値を伴わない項目（閉店した）: 入力欄が出ないことを撮る
await page
	.getByTestId("restaurant-report-field-closed")
	.click()
	.catch((e) => console.log("report closed:", e.message));
await page.waitForTimeout(600);
await shot("restaurant-report-2-closed-no-input");

// 値を伴う項目（営業時間）: 入力欄が **空で** 出ることを撮る
await page
	.getByTestId("restaurant-report-field-opening_hours")
	.click()
	.catch((e) => console.log("report hours:", e.message));
await page.waitForTimeout(600);
await shot("restaurant-report-3-hours-empty-input");

await page
	.getByTestId("restaurant-report-value-input")
	.fill("月〜金 11:00〜14:00 / 17:00〜22:00、土日祝 休み")
	.catch((e) => console.log("report fill:", e.message));
await page.waitForTimeout(400);
await shot("restaurant-report-4-filled");

await page
	.getByTestId("restaurant-report-submit")
	.click()
	.catch((e) => console.log("report submit:", e.message));
await page
	.getByTestId("restaurant-report-accepted")
	.waitFor({ timeout: 30000 })
	.catch((e) => console.log("report accepted wait:", e.message));
await page.waitForTimeout(600);
await shot("restaurant-report-5-accepted");

// 9. #1264 料理が 1 品も無い店。見出しの下を真っ白にせず、記録への入口を出す
await goto("/ja-JP/restaurant/r-empty");
await page
	.getByTestId("restaurant-reviews-empty")
	.waitFor({ timeout: 60000 })
	.catch((e) => console.log("reviews empty wait:", e.message));
await page.waitForTimeout(800);
await shot("restaurant-reviews-empty");

await browser.close();
