/** #2194 店のページ（営業時間・紹介・お知らせ・メニュー）と、電話 AI・広告の下地になる一般向けの行 */
import { addDays } from "@shared/domain/serviceDate";
import { StorePublisher } from "../../../api/src/v1/business/stores/store-publisher";
import type { Tx } from "../../../api/src/core/business";
import { MEMBERS, seedId } from "./ids";
import { itemId, menuId as menuIdOf, MENUS, type SeedItem } from "./menu";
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
						? "年末年始も休まず、11 時から 23 時まで営業します。"
						: "12 月 31 日から 1 月 2 日までお休みです。年始は 1 月 3 日から営業します。",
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

/** 品目に登録した料理の写真。メニューを作り直した後に、同じ品目へ戻す */
export type MenuPhotos = readonly {
	menu_item_id: string;
	dish_media_id: string;
	sort_order: number;
	linked_by: string;
	category_id: string;
}[];
export const readMenuPhotos = (tx: Tx, storeIds: readonly string[]): Promise<MenuPhotos> =>
	tx.$queryRaw<MenuPhotos>`
		SELECT link.menu_item_id, link.dish_media_id, link.sort_order, link.linked_by, dish.category_id
		FROM restaurant_menu_item_media link
		JOIN dish_media media ON media.id = link.dish_media_id AND media.deleted_at IS NULL
		JOIN dishes dish ON dish.id = media.dish_id
		WHERE media.owner_store_id = ANY(${storeIds}::uuid[])`;

const wordsOf = (item: SeedItem): readonly string[] => item.category ?? [item.name];

/** 料理カテゴリーの一覧は開発用の DB にあるものを使う。見つからない品目は、未設定のまま登録する */
async function findCategories(tx: Tx, items: readonly SeedItem[]): Promise<(item: SeedItem) => string | null> {
	const rows = await tx.dish_category_variants.findMany({
		where: { surface_form: { in: items.flatMap(wordsOf) } },
		select: { surface_form: true, dish_category_id: true },
	});
	const byWord = new Map(rows.map((row) => [row.surface_form, row.dish_category_id]));
	return (item) => wordsOf(item).flatMap((word) => byWord.get(word) ?? [])[0] ?? null;
}

/** 前に登録した写真を残したまま、メニューを作り直す。料理カテゴリーが見つからなかった品目の名前を返す */
export async function writeMenus(
	tx: Tx,
	shop: Shop,
	context: { nowMs: number; today: string; photos: MenuPhotos },
): Promise<string[]> {
	const { nowMs, today, photos } = context;
	const categoryOf = await findCategories(
		tx,
		MENUS[shop.key].flatMap((menu) => Object.values(menu.sections).flat()),
	);
	// 写真は料理カテゴリーの料理（dishes）に属する。写真のある品目は、登録済みのカテゴリーのままにする
	const photographed = new Map(photos.map((photo) => [photo.menu_item_id, photo.category_id]));
	const written = new Set<string>();
	const uncategorized: string[] = [];
	const checkedAt = new Date(nowMs - 20 * DAY);
	const owned = { restaurant_id: shop.restaurantId };
	for (const [menuIndex, menu] of MENUS[shop.key].entries()) {
		const menuId = menuIdOf(shop, menu.name);
		await tx.restaurant_menus.create({
			data: {
				...owned,
				id: menuId,
				owner_store_id: shop.storeId,
				name: menu.name,
				kind: menu.kind,
				is_published: menu.isPublished,
				valid_from: menu.kind === "seasonal" ? new Date(addDays(today, 7)) : null,
				publish_at: menu.isPublished ? checkedAt : null,
				sort_order: menuIndex,
			},
			select: { id: true },
		});
		for (const [sectionIndex, [sectionName, items]] of Object.entries(menu.sections).entries()) {
			const sectionId = seedId(`${shop.key}:menu:${menu.name}:${sectionName}`);
			await tx.restaurant_menu_sections.create({
				data: { id: sectionId, menu_id: menuId, name: sectionName, sort_order: sectionIndex },
				select: { id: true },
			});
			await tx.restaurant_menu_items.createMany({
				data: items.map((item: SeedItem, index) => {
					const id = itemId(shop, menu.name, sectionName, item.name);
					const { allergens = [] } = item;
					const status = allergens.length > 0 ? "listed" : item.hasNoAllergens ? "none" : "unchecked";
					const categoryId = photographed.get(id) ?? categoryOf(item);
					written.add(id);
					if (!categoryId) uncategorized.push(item.name);
					return {
						...owned,
						id,
						menu_id: menuId,
						section_id: sectionId,
						name: item.name,
						description: item.description ?? null,
						price_amount: item.price,
						takeout_price_amount: item.takeoutPrice ?? null,
						price_note: item.priceNote ?? null,
						is_alcohol: item.isAlcohol ?? false,
						is_signature: item.isSignature ?? false,
						is_available: !item.isSoldOut,
						labels: [...(item.labels ?? [])],
						allergen_status: status,
						allergens: [...allergens],
						allergen_checked_at: status === "unchecked" ? null : checkedAt,
						translations: item.en ? { en: { name: item.en } } : {},
						dish_category_id: categoryId,
						sort_order: index,
					};
				}),
			});
		}
	}
	await tx.restaurant_menu_item_media.createMany({
		data: photos.filter((photo) => written.has(photo.menu_item_id)).map(({ category_id: _category, ...link }) => link),
	});
	return uncategorized;
}
