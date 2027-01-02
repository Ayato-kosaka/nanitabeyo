/** #2194 店のページ（営業時間・紹介・お知らせ・メニュー）と、電話 AI・広告の下地になる一般向けの行 */
import { addDays } from "@shared/domain/serviceDate";
import { StorePublisher } from "../../../api/src/v1/business/stores/store-publisher";
import type { Tx } from "../../../api/src/core/business";
import { MEMBERS, seedId } from "./ids";
import { itemId, MENUS, sectionId, type SeedItem } from "./menu";
import type { Shop } from "./shops";

const [owner] = MEMBERS;
const DAY = 86_400_000;

/** 店舗マスターの行。本物の地図の店と混ざらないよう、番号は seed- で始める */
export async function writeRestaurant(tx: Tx, shop: Shop): Promise<void> {
	const { restaurantId, name, latitude, longitude, address } = shop;
	await tx.$executeRaw`
		INSERT INTO restaurants (id, google_place_id, name, name_language_code, latitude, longitude, address, country_code, created_by_source)
		VALUES (${restaurantId}::uuid, ${`seed-${shop.key}`}, ${name}, 'ja', ${latitude}, ${longitude}, ${address}, 'JP', 'owner')
		ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, address = EXCLUDED.address, latitude = EXCLUDED.latitude,
			longitude = EXCLUDED.longitude, closed_at = NULL`;
}

export async function writeStorePage(tx: Tx, shop: Shop, nowMs: number): Promise<void> {
	const { restaurantId, storeId } = shop;
	const publisher = new StorePublisher();
	const store = await publisher.readStore(tx, storeId);
	await publisher.writeWeek(tx, store, {
		week: shop.week.map((slots) => [...slots]),
		lastOrderFoodMinutes: 60,
		lastOrderDrinkMinutes: 30,
	});
	await publisher.writeExceptions(tx, store);
	await publisher.writeLinks(tx, store, { phone: shop.phoneE164, website: `https://${shop.slug}.example.com/` });
	const profile = {
		is_published: true,
		headline: shop.headline,
		description: shop.description,
		access_note: shop.accessNote,
		payment_methods: ["cash", "credit_card", "qr_payment"],
		amenities: shop.key === "bistro" ? ["wifi", "terrace"] : ["wifi", "kids_chair", "power_outlet"],
		has_private_room: true,
		can_private_hire: shop.key !== "izakaya",
		has_parking: false,
		welcomes_children: true,
		smoking: "none",
		budget_lunch_amount: shop.budget.lunch,
		budget_dinner_amount: shop.budget.dinner,
		name_kana: shop.kana,
		last_order_food_minutes: 60,
		last_order_drink_minutes: 30,
		updated_by: owner.userId,
	};
	await tx.restaurant_profiles.upsert({
		where: { restaurant_id_owner_store_id: { restaurant_id: restaurantId, owner_store_id: storeId } },
		create: { ...profile, restaurant_id: restaurantId, owner_store_id: storeId },
		update: profile,
		select: { restaurant_id: true },
	});
	await tx.restaurant_news.createMany({
		data: [
			{
				title: "年末年始の営業時間",
				body:
					shop.key === "hall"
						? "年末年始も休まず、11時から23時まで営業します。"
						: "12月31日から1月2日までお休みです。年始は1月3日から営業します。",
			},
			{ title: "新しいメニューを始めました", body: "冬の鍋と、あたたかい飲み物を足しました。" },
		].map((news, index) => ({
			...news,
			id: seedId(`${shop.key}:news:${index}`),
			restaurant_id: restaurantId,
			owner_store_id: storeId,
			is_published: true,
			starts_at: new Date(nowMs - (3 + index * 6) * DAY),
			ends_at: new Date(nowMs + (20 + index * 10) * DAY),
			created_by: owner.userId,
		})),
	});
}

/** 料理に登録した写真・動画と、関連付けた投稿。料理を登録し直した後に、同じ料理へ戻す */
export type MenuMedia = readonly {
	menu_item_id: string;
	dish_media_id: string;
	kind: string;
	sort_order: number;
	linked_by: string;
	/** 品目の料理の種類。未設定は null */
	category_id: string | null;
	thumbnail_path: string | null;
}[];
export const readMenuMedia = (tx: Tx, storeIds: readonly string[]): Promise<MenuMedia> =>
	tx.$queryRaw<MenuMedia>`
		SELECT link.menu_item_id, link.dish_media_id, link.kind, link.sort_order, link.linked_by, dish.category_id, media.thumbnail_path
		FROM restaurant_menu_item_media link
		JOIN restaurant_menu_items item ON item.id = link.menu_item_id AND item.owner_store_id = ANY(${storeIds}::uuid[])
		JOIN dish_media media ON media.id = link.dish_media_id AND media.deleted_at IS NULL
		LEFT JOIN dishes dish ON dish.id = item.dish_id`;

const wordsOf = (item: SeedItem): readonly string[] =>
	item.category === undefined ? [item.name] : (item.category ?? []);

/** 料理の種類の一覧は開発用の DB にあるものを使う。見つからない料理は、未設定・非公開で登録する */
async function findCategories(tx: Tx, items: readonly SeedItem[]): Promise<(item: SeedItem) => string | null> {
	const rows = await tx.dish_category_variants.findMany({
		where: { surface_form: { in: items.flatMap(wordsOf) } },
		select: { surface_form: true, dish_category_id: true },
	});
	const byWord = new Map(rows.map((row) => [row.surface_form, row.dish_category_id]));
	return (item) => wordsOf(item).flatMap((word) => byWord.get(word) ?? [])[0] ?? null;
}

/** 料理の種類 → この店舗の料理（dishes）の ID。無いものは作る */
async function dishesOf(tx: Tx, restaurantId: string, categoryIds: readonly string[]): Promise<Map<string, string>> {
	await tx.dishes.createMany({
		data: [...new Set(categoryIds)].map((id) => ({ restaurant_id: restaurantId, category_id: id })),
		skipDuplicates: true,
	});
	const rows = await tx.dishes.findMany({
		where: { restaurant_id: restaurantId, category_id: { in: [...categoryIds] } },
		select: { id: true, category_id: true },
	});
	return new Map(rows.map((row) => [row.category_id, row.id]));
}

/** 前に登録した写真・動画・関連付けを残したまま、料理を登録し直す。料理の種類が見つからなかった料理の名前を返す */
export async function writeMenus(
	tx: Tx,
	shop: Shop,
	context: { nowMs: number; today: string; media: MenuMedia },
): Promise<string[]> {
	const { nowMs, today, media } = context;
	const sections = Object.entries(MENUS[shop.key]);
	const categoryOf = await findCategories(
		tx,
		sections.flatMap(([, items]) => items),
	);
	// 写真は料理の種類（dishes）に属する。写真のある料理は、登録済みの種類のままにする
	const registered = new Map(media.map((link) => [link.menu_item_id, link.category_id]));
	const categoryIdOf = (item: SeedItem) => registered.get(itemId(shop, item.name)) ?? categoryOf(item);
	const dishes = await dishesOf(
		tx,
		shop.restaurantId,
		sections.flatMap(([, items]) => items.flatMap((item) => categoryIdOf(item) ?? [])),
	);
	const written = new Set<string>();
	const uncategorized: string[] = [];
	const checkedAt = new Date(nowMs - 20 * DAY);
	const owned = { restaurant_id: shop.restaurantId, owner_store_id: shop.storeId };
	const dayFrom = (days: number) => new Date(addDays(today, days));
	await tx.restaurant_menu_sections.createMany({
		data: sections.map(([name], index) => ({ ...owned, id: sectionId(shop, name), name, sort_order: index })),
	});
	await tx.restaurant_menu_items.createMany({
		data: sections.flatMap(([sectionName, items]) =>
			items.map((item, index) => {
				const id = itemId(shop, item.name);
				const { allergens = [], state } = item;
				const status = allergens.length > 0 ? "listed" : item.hasNoAllergens ? "none" : "unchecked";
				const categoryId = categoryIdOf(item);
				written.add(id);
				if (!categoryId && item.category !== null) uncategorized.push(item.name);
				return {
					...owned,
					id,
					section_id: sectionId(shop, sectionName),
					name: item.name,
					description: item.description ?? null,
					price_amount: item.price,
					takeout_price_amount: item.takeoutPrice ?? null,
					price_note: item.priceNote ?? null,
					is_alcohol: item.isAlcohol ?? false,
					is_signature: item.isSignature ?? false,
					is_available: !item.isSoldOut,
					is_published: state !== "draft" && categoryId !== null,
					listed_from: state === "upcoming" ? dayFrom(7) : state === "ended" ? dayFrom(-60) : null,
					listed_until: state === "upcoming" ? dayFrom(37) : state === "ended" ? dayFrom(-10) : null,
					serving_slots: [...(item.servingSlots ?? [])],
					labels: [...(item.labels ?? [])],
					allergen_status: status,
					allergens: [...allergens],
					allergen_checked_at: status === "unchecked" ? null : checkedAt,
					translations: item.en ? { en: { name: item.en } } : {},
					dish_id: categoryId && dishes.get(categoryId),
					sort_order: index,
				};
			}),
		),
	});
	await tx.restaurant_menu_item_media.createMany({
		data: media.filter((link) => written.has(link.menu_item_id)).map(({ category_id: _category, thumbnail_path: _thumbnail, ...link }) => link),
	});
	return uncategorized;
}
