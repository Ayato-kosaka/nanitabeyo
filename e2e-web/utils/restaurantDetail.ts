import type { Page } from "@playwright/test";
import type { CreateRestaurantReportDto } from "@shared/api/v1/dto";
import type {
	CreateRestaurantReportResponse,
	DishMediaEntry,
	GetRestaurantByIdResponse,
	GetRestaurantOpeningHoursResponse,
	GetRestaurantProfileResponse,
	QueryRestaurantDishMediaResponse,
} from "@shared/api/v1/res";
import type { DishCardMedia, RestaurantDishes } from "@shared/contracts/dishes";
import { stubDishMediaTracking } from "./dishMediaTracking";

/**
 * 🏪 店舗詳細まわり（#1386 でルート化した 4 画面）の E2E 用ユーティリティ
 *
 * ## なぜ API をモックするのか
 * 検証対象は「店舗詳細・入札・料理カテゴリ選択・フィードが **URL で指せる画面** になったこと」
 * であって、店舗やレビューのデータそのものではない。実データで検証しようとすると
 *
 * - 事前に dev DB へ店舗を作る（`POST /v1/restaurants` = @mutation 相当の書き込み）
 * - restaurantId をテストへ受け渡す
 * - Google Places のサジェスト結果に依存する（`tests/authenticated/review-post.spec.ts` の
 *   コメントにあるとおり、カタログ内で最もフレークしやすい経路）
 *
 * という前提が必要になり、ルーティングの不変条件と無関係な理由で落ちる。
 * 店舗取得 API を `page.route()` で固定レスポンスに差し替えれば、**匿名セッションのまま**
 * 決定論的に 4 画面を開けるうえ dev DB を一切汚さない（このテストが @mutation にならない理由）。
 *
 * ⚠️ **BaseResponse の封筒 `{ success, data }` を外さないこと。** `useAPICall` は `data` だけを
 * 取り出すので、素のレスポンスを返すと undefined が渡って画面がエラー表示になる
 *（utils/dishCategoryGroupVote.ts で 3 spec がこれで落ちた実績がある）。
 */

/** 固定 restaurantId。モックするので実在しなくてよい */
export const MOCK_RESTAURANT_ID = "e2e-1386-restaurant";

/** 店舗名。画面に出るのでアサーションから参照できるようにしておく */
export const MOCK_RESTAURANT_NAME = "E2E 自動テスト食堂";

/**
 * `GET /v1/restaurants/:id`（末尾にセグメントを持つ dish-media 系とは一致させない）。
 *
 * ⚠️ `search` を除外しているのは、地図の周辺検索（`GET /v1/restaurants/search`）が同じ形の URL で、
 * こちらは **配列** を返すため。除外しないと地図を開いたテストで型の違う応答を渡すことになる。
 */
const DETAIL_URL_PATTERN = /\/v1\/restaurants\/(?!search)[^/?]+(\?.*)?$/;

/** `GET /v1/restaurants/:id/dishes`（#2404 «この店の料理» の一覧） */
const DISHES_URL_PATTERN = /\/v1\/restaurants\/[^/?]+\/dishes(\?.*)?$/;

/** `GET /v1/restaurants/:id/dishes/:cardId/media`（料理を押して開く再生画面が使う） */
const DISH_CARD_MEDIA_URL_PATTERN = /\/v1\/restaurants\/[^/?]+\/dishes\/([^/?]+)\/media(\?.*)?$/;

/** `GET /v1/restaurants/:id/dish-media`（料理を指定しない `/feed` の URL が使う） */
const DISH_MEDIA_URL_PATTERN = /\/v1\/restaurants\/[^/?]+\/dish-media(\?.*)?$/;

/**
 * `GET /v1/restaurants/:id/opening-hours`（#1666 で店舗詳細が呼ぶようになった）。
 *
 * ⚠️ これを固定していないと **実 API へ漏れる**。`MOCK_RESTAURANT_ID` は UUID ではないので
 * `RestaurantIdParamsDto` の `@IsUUID()` が弾いて **400** になり、console error ゲート
 * （`fixtures/test.ts`）がこの spec を «ルーティングとは無関係な理由で» 落とす。
 * 実際に 2026-09-09〜09-12 の夜間で 3 夜落ちた（#1666 をマージした日から）。
 */
const OPENING_HOURS_URL_PATTERN = /\/v1\/restaurants\/[^/?]+\/opening-hours(\?.*)?$/;

/** `GET /v1/restaurants/:id/profile`（電話・住所・SNS） */
const PROFILE_URL_PATTERN = /\/v1\/restaurants\/[^/?]+\/profile(\?.*)?$/;

/** `POST /v1/restaurants/:id/actions`（開いた・予約・電話・地図の記録） */
const ACTIONS_URL_PATTERN = /\/v1\/restaurants\/[^/?]+\/actions(\?.*)?$/;

/** `POST /v1/maps/embed-token`（地図を表示する画面が呼ぶ。店舗詳細は呼ばない） */
const MAPS_EMBED_TOKEN_URL_PATTERN = /\/v1\/maps\/embed-token(\?.*)?$/;
/** `GET /v1/maps/embed?token=...`（地図の中身。Google へは出さない） */
const MAPS_EMBED_URL_PATTERN = /\/v1\/maps\/embed\?/;

/** `POST /v1/restaurant-reports` */
const REPORT_URL_PATTERN = /\/v1\/restaurant-reports(\?.*)?$/;

/**
 * `MOCK_RESTAURANT_ID` 配下の **まだ個別に固定していない** サブリソースを受け止める網。
 *
 * ## なぜ «個別に足す» だけで終わらせないのか
 * 上の opening-hours の事故は «画面が新しい API を呼ぶようになったのに、ここが追随していない»
 * という **形** の欠陥で、同じ形は画面へ 1 本 API が足されるたびに再発する。
 * 個別のパターンを足して回るのは «次に足した人» を待つことなので、形ごと塞ぐ。
 *
 * この店は実在しないので、ここへ来たリクエストは **実 API では必ず 400 / 404 になる**。
 * つまり網で受けて困るものは無い（受けなければ console error ゲートで落ちるだけ）。
 * ⚠️ 網は «エラーにしない» だけで «正しい中身を返す» わけではない。中身が要る API は
 * 上のように個別のパターンで固定すること（網より **後に** 登録すれば個別の方が勝つ）。
 */
const MOCK_RESTAURANT_ANY_SUBRESOURCE_PATTERN = new RegExp(`/v1/restaurants/${MOCK_RESTAURANT_ID}(/[^?]*)?(\\?.*)?$`);

/** 店舗詳細の URL（`app/[locale]/restaurant/[restaurantId].tsx`） */
export function restaurantDetailPath(restaurantId: string = MOCK_RESTAURANT_ID, locale = "ja-JP"): string {
	return `/${locale}/restaurant/${restaurantId}`;
}

/** 店舗詳細配下の子ルート（`dish-category` / `feed`）の URL */
export function restaurantSubPath(
	segment: "dish-category" | "feed",
	restaurantId: string = MOCK_RESTAURANT_ID,
	locale = "ja-JP",
): string {
	return `${restaurantDetailPath(restaurantId, locale)}/${segment}`;
}

/** 固定の店舗詳細レスポンス */
function buildRestaurantDetail(): GetRestaurantByIdResponse {
	return {
		restaurant: {
			id: MOCK_RESTAURANT_ID,
			name: MOCK_RESTAURANT_NAME,
			google_place_id: "e2e-1386-place",
			latitude: 35.681236,
			longitude: 139.767125,
			image_url: "",
			imageUrls: undefined,
			// 型は shared の SupabaseRestaurants 由来で、画面が参照しないカラムまで必須になっている。
			// ここでは «画面が読む分だけ» を埋めてキャストで通す（アプリ側の型を緩めないため）
		} as unknown as GetRestaurantByIdResponse["restaurant"],
		meta: { reviewCount: 0, averageRating: 0, totalCents: 0, maxEndDate: null },
	};
}

/**
 * 固定の営業時間。**既定は «1 件も無い»**（`days` が空なら画面は欄ごと出さない）。
 *
 * ルーティングの検証に営業時間は要らないので «出さない» を既定にする。`withItem` は画面の撮影用で、
 * 昼夜 2 コマ・日またぎ・定休を 1 つずつ含む。
 */
function buildOpeningHours(withItem: boolean): GetRestaurantOpeningHoursResponse {
	if (!withItem) return { days: [], sources: [], fetchedAt: null };
	const lunch = { opensAt: "11:30", closesAt: "14:00", crossesMidnight: false };
	const dinner = { opensAt: "17:30", closesAt: "23:00", crossesMidnight: false };
	const late = { opensAt: "17:30", closesAt: "02:00", crossesMidnight: true };
	const spansOf = (day: number) => (day === 1 ? [] : day >= 5 ? [lunch, late] : [lunch, dinner]);
	return {
		days: Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, spans: spansOf(dayOfWeek) })),
		sources: ["official_site"],
		fetchedAt: "2026-10-04T00:00:00.000Z",
	};
}

/** 電話番号。画面に出る形（`display`）はアサーションからも参照する */
export const MOCK_PHONE = { e164: "+81300000000", display: "03-0000-0000" };

function buildProfile(withPhone: boolean): GetRestaurantProfileResponse {
	return {
		address: "東京都千代田区丸の内1-1-1",
		phone: withPhone ? MOCK_PHONE : null,
		links: [],
		mapCenter: { lat: 35.681236, lng: 139.767125 },
		isManagedByStore: false,
		isClosed: false,
	};
}

/** 一覧に 1 品だけ出すときの dish_media id。押下先（feed）のアサーションから参照する */
export const MOCK_DISH_MEDIA_ID = "e2e-1386-dish-media";

/**
 * «この店の料理» の一覧。`withItem` で、投稿だけの料理を 1 品返す。
 * 店舗が登録した料理まで要る試験は、`dishes` に一覧を渡す。
 */
function buildDishes(withItem: boolean): RestaurantDishes {
	const card: RestaurantDishes["cards"][number] = {
		id: "e2e-2404-card",
		type: "posts",
		menuItemId: null,
		dishId: "e2e-1386-dish",
		dishCategoryId: "Q1",
		name: "E2E ラーメン",
		price: null,
		rating: null,
		cover: {
			dishMediaId: MOCK_DISH_MEDIA_ID,
			thumbnailUrl: MOCK_IMAGE,
			isVideo: false,
			origin: "guest",
			isSponsored: false,
		},
		mediaCount: 1,
		servingSlots: [],
		isDrink: false,
		isSoldOut: false,
		soldOutSlots: [],
	};
	return { cards: withItem ? [card] : [], priceList: [], filters: [] };
}

/**
 * 1 つの料理の写真・動画・投稿。一覧の料理ごとに、表紙と同じ出所の 1 件を返す。
 * 店舗が登録した料理は、`registered` に詳しい内容を渡す。
 */
function buildDishCardMedia(card: RestaurantDishes["cards"][number], registered: DishCardMedia["dish"]): DishCardMedia {
	const entry = buildMockDishMediaEntry();
	const { dishMediaId: id, origin } = card.cover;
	return {
		items: [
			{
				origin,
				name: card.name,
				price: origin === "store" ? card.price : null,
				entry: { ...entry, dish_media: { ...entry.dish_media, id, isStorePhoto: origin === "store" } },
			},
		],
		nextCursor: null,
		card,
		dish: registered,
	};
}

/**
 * 料理を指定しない `/feed` の投稿。既定は 0 件（ルーティングの検証には影響しない）。
 *
 * 中身は `buildMockDishMediaEntry`（検索結果の画面と同じ 1 件）。
 */
function buildDishMedia(withItem: boolean): QueryRestaurantDishMediaResponse {
	return { data: withItem ? [buildMockDishMediaEntry()] : [], nextCursor: null };
}

/** 外へ取りに行かずに «絵が出ている» 状態を作る。web は `data:` の SVG をそのまま描ける */
export const MOCK_IMAGE = `data:image/svg+xml,${encodeURIComponent(
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400"><rect width="300" height="400" fill="#c96f3b"/><circle cx="150" cy="200" r="100" fill="#f3e3c3"/><circle cx="150" cy="200" r="70" fill="#a2492a"/></svg>',
)}`;

/**
 * 検索結果・店舗詳細・投稿のフィードのどれにも渡せる 1 件。
 *
 * ⚠️ 型は shared の DishMediaEntry 由来で、画面が読まないカラムまで必須になっている。
 *    «画面が読む分だけ» 埋めてキャストで通す（アプリ側の型を緩めないため）。
 */
export function buildMockDishMediaEntry(): DishMediaEntry {
	return {
		restaurant: buildRestaurantDetail().restaurant,
		dish: {
			id: "e2e-1386-dish",
			restaurant_id: MOCK_RESTAURANT_ID,
			category_id: "Q1",
			name: "E2E ラーメン",
			reviewCount: 0,
			averageRating: 0,
			priceBand: null,
		},
		dish_media: {
			id: MOCK_DISH_MEDIA_ID,
			dish_id: "e2e-1386-dish",
			media_type: "image",
			render_type: "stored",
			mediaUrl: MOCK_IMAGE,
			thumbnailImageUrl: MOCK_IMAGE,
			media_processing_status: "completed",
			thumbnail_processing_status: "completed",
			isSaved: false,
			isLiked: false,
			isEaten: false,
			isMine: false,
			likeCount: 0,
		},
		dish_reviews: [],
	} as unknown as DishMediaEntry;
}

/**
 * 店舗詳細が呼ぶ API を固定レスポンスへ差し替える。
 *
 * `page.goto()` より前に呼ぶこと（route の登録前に飛んだリクエストは素通しになる）。
 *
 * ⚠️ **Playwright は «後から登録した route を先に» 見る。** 登録順は «広い → 狭い» にすること。
 * 先頭の網（`MOCK_RESTAURANT_ANY_SUBRESOURCE_PATTERN`）は最初に登録するので、
 * あとから登録した個別パターンが必ず勝つ。
 */
export async function mockRestaurantDetail(
	page: Page,
	options: {
		withDishMedia?: boolean;
		withPhone?: boolean;
		withOpeningHours?: boolean;
		/** 一覧をそのまま差し替える。省略時は `withDishMedia` に従う */
		dishes?: RestaurantDishes;
		/** 店舗が登録した料理の詳しい内容（`menuItemId` が一致する料理を開いたときに返す） */
		registeredDishes?: NonNullable<DishCardMedia["dish"]>[];
	} = {},
): Promise<void> {
	/*
	いちばん広い網を «最初に» 登録する（= いちばん弱い）。個別に固定していないサブリソースが
	実 API へ漏れて 400 / 404 になり、console error ゲートで «無関係な理由の赤» を作るのを防ぐ。

	⚠️ 握り潰さない。**どの URL が網に落ちたかを CI のログへ必ず出す。**
	   黙って 200 を返すと «画面に何も出ない理由» が誰にも分からなくなる。
	*/
	await page.route(MOCK_RESTAURANT_ANY_SUBRESOURCE_PATTERN, async (route) => {
		process.stdout.write(
			`[mockRestaurantDetail] 固定していない店舗 API が呼ばれた: ${route.request().url()}\n` +
				"  → 中身が要るなら utils/restaurantDetail.ts へ個別のパターンを足すこと\n",
		);
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ success: true, data: null }),
		});
	});
	// #1386 投稿を選ぶとフィードが開き、架空のメディア ID の表示ログが実際の API へ送られて 400 になる
	await stubDishMediaTracking(page);
	await page.route(DETAIL_URL_PATTERN, async (route) => {
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ success: true, data: buildRestaurantDetail() }),
		});
	});
	const dishes = options.dishes ?? buildDishes(options.withDishMedia === true);
	await page.route(DISHES_URL_PATTERN, async (route) => {
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ success: true, data: dishes }),
		});
	});
	await page.route(DISH_CARD_MEDIA_URL_PATTERN, async (route) => {
		const cardId = DISH_CARD_MEDIA_URL_PATTERN.exec(route.request().url())?.[1];
		const card = dishes.cards.find(({ id }) => id === cardId);
		const registered = options.registeredDishes?.find(({ id }) => id === card?.menuItemId) ?? null;
		await route.fulfill({
			status: card ? 200 : 404,
			contentType: "application/json",
			body: JSON.stringify(
				card
					? { success: true, data: buildDishCardMedia(card, registered) }
					: { success: false, data: null, errorCode: "NOT_FOUND", message: "Dish card not found" },
			),
		});
	});
	await page.route(DISH_MEDIA_URL_PATTERN, async (route) => {
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ success: true, data: buildDishMedia(options.withDishMedia === true) }),
		});
	});
	await page.route(OPENING_HOURS_URL_PATTERN, async (route) => {
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ success: true, data: buildOpeningHours(options.withOpeningHours === true) }),
		});
	});
	await page.route(PROFILE_URL_PATTERN, async (route) => {
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ success: true, data: buildProfile(options.withPhone === true) }),
		});
	});
	// 店のページを開いた・操作した記録
	await page.route(ACTIONS_URL_PATTERN, async (route) => {
		await route.fulfill({
			status: 201,
			contentType: "application/json",
			body: JSON.stringify({ success: true, data: null }),
		});
	});
	await page.route(MAPS_EMBED_TOKEN_URL_PATTERN, async (route) => {
		await route.fulfill({
			status: 201,
			contentType: "application/json",
			body: JSON.stringify({ success: true, data: { token: "e2e-maps-embed-token" } }),
		});
	});
	await page.route(MAPS_EMBED_URL_PATTERN, async (route) => {
		await route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>stubbed map</body></html>" });
	});
}

/**
 * «この情報が違う» の送信を受け止め、**送られた中身** を返す。
 *
 * 書き込みを差し替えるので dev DB は汚れない。DB に入る所までは `api` のテストが見ている。
 */
export async function mockRestaurantReport(page: Page): Promise<{ received: () => CreateRestaurantReportDto[] }> {
	const received: CreateRestaurantReportDto[] = [];
	await page.route(REPORT_URL_PATTERN, async (route) => {
		received.push(route.request().postDataJSON() as CreateRestaurantReportDto);
		const data: CreateRestaurantReportResponse = { reportId: "e2e-report", status: "pending", alreadyReported: false };
		await route.fulfill({
			status: 201,
			contentType: "application/json",
			body: JSON.stringify({ success: true, data }),
		});
	});
	return { received: () => received };
}
