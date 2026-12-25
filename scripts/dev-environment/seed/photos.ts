/**
 * #2197 見本の 3 店のメニュー・コース・店のページに、写真を付ける。使い方は ../README.md。
 * #2280 募集中の見本の店舗には、見本の投稿者として投稿もする。一般向けの画面で «PR» を確認するため。
 *
 *   seed.sh photos <写真のフォルダ>
 *
 * | 環境変数 | 意味 |
 * | --- | --- |
 * | API_BASE_URL | 開発環境の API |
 * | SUPABASE_URL / SUPABASE_ANON_KEY | ログインするプロジェクト |
 * | SEED_LOGIN_PASSWORD | 見本のログインのパスワード（logins で使った値） |
 *
 * 【設計】
 * - Storage へ直接は置かず、店の画面と同じ API へ送る。大きさ・向き・置き場所・権限が本物と同じになる。
 * - 写真は AI の生成画像で、リポジトリには入れない。見本の店だけに使う（実在の店の品として見せない）。
 * - 既に写真がある品・コース・店は飛ばす。店の画面から差し替えた写真を戻さない。
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CourseList } from "@shared/contracts/courses";
import type { MenuDetail } from "@shared/contracts/menus";
import type { CreatedPhoto, PhotoList, UploadedImage, UploadedMenuPhoto } from "@shared/contracts/storeMedia";
import type {
	CreateDishResponse,
	CreateUserUploadSignedUrlResponse,
	QueryRestaurantDishMediaResponse,
} from "@shared/v1/res";
import { required, signIn } from "./auth";
import { campaignIdOf, CREATORS, MEMBERS, postCategoryIdOf, seedId } from "./ids";
import { itemId, menuId, MENUS, STORE_PHOTOS } from "./menu";
import { type Shop, SHOPS } from "./shops";

const [, , directory] = process.argv;
const picture = (name: string): Buffer => {
	const file = ["1200", "1536", "1600"].map((size) => join(directory, `${name}-${size}.webp`)).find(existsSync);
	if (!file) throw new Error(`写真がありません: ${name}`);
	return readFileSync(file);
};

function client(token: string, shop: Shop) {
	const base = `${required("API_BASE_URL").replace(/\/$/, "")}/v1/business/stores/${shop.storeId}`;
	return async <T>(method: string, path: string, body?: unknown): Promise<T> => {
		const isImage = Buffer.isBuffer(body);
		const response = await fetch(`${base}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${token}`,
				...(body !== undefined && { "content-type": isImage ? "image/webp" : "application/json" }),
			},
			body: isImage ? new Uint8Array(body) : body === undefined ? undefined : JSON.stringify(body),
		});
		const text = await response.text();
		if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
		return (text ? JSON.parse(text).data : null) as T;
	};
}

async function addPhotos(shop: Shop, token: string): Promise<{ items: number; courses: number; photos: number }> {
	const call = client(token, shop);
	const uploaded = new Map<string, Promise<string>>();
	const upload = (name: string): Promise<string> => {
		if (!uploaded.has(name)) {
			uploaded.set(
				name,
				call<UploadedImage>("POST", "/media/images", picture(name)).then(({ image }) => image.path),
			);
		}
		return uploaded.get(name)!;
	};
	const done = { items: 0, courses: 0, photos: 0 };

	for (const menu of MENUS[shop.key]) {
		const { items } = await call<MenuDetail>("GET", `/menus/${menuId(shop, menu.name)}`);
		// 料理の写真は、料理カテゴリーのある品目にだけ登録できる
		const plain = new Set(items.filter((item) => item.photos.length === 0 && item.dishCategory).map((item) => item.id));
		const changes: { id: string; set: { photos: { uploadPath: string }[] } }[] = [];
		for (const [section, dishes] of Object.entries(menu.sections)) {
			for (const { name, photo } of dishes) {
				const id = itemId(shop, menu.name, section, name);
				if (!photo || !plain.has(id)) continue;
				const { uploadPath } = await call<UploadedMenuPhoto>("POST", "/media/menu-photos", picture(photo));
				changes.push({ id, set: { photos: [{ uploadPath }] } });
			}
		}
		if (changes.length > 0) await call("PATCH", "/menu-items", { items: changes });
		done.items += changes.length;
	}

	const { courses } = await call<CourseList>("GET", "/courses");
	for (const { id, photos } of shop.courses) {
		const course = courses.find((row) => row.id === id);
		if (!course || course.images.length > 0) continue;
		await call("PATCH", `/courses/${id}`, { lockNo: course.lockNo, imagePaths: await Promise.all(photos.map(upload)) });
		done.courses++;
	}

	const { photos } = await call<PhotoList>("GET", "/photos");
	if (photos.length > 0) return done;
	for (const [index, { photo: name, kind }] of STORE_PHOTOS[shop.key].entries()) {
		const id = seedId(`${shop.key}:photo:${name}`);
		await call<CreatedPhoto>("POST", `/photos?id=${id}&kind=${kind}`, picture(name));
		await call("PATCH", `/photos/${id}`, { caption: "見本の写真です" });
		if (index === 0) await call("PUT", "/photos/cover", { photoId: id });
		done.photos++;
	}
	return done;
}

/** 参加・報酬を受け取らない・受け取りの登録なし。どれも «PR» と表示される */
const POSTS = [
	{ creator: CREATORS[0], photo: "d-sashimi", dish: "sashimi", isOptedOut: false },
	{ creator: CREATORS[1], photo: "d-nabe", dish: "nabe", isOptedOut: true },
	{ creator: CREATORS[5], photo: "d-yakitori", dish: "yakitori", isOptedOut: null },
];

/** 一般向けのアプリと同じ API で投稿する。«PR» の付いた投稿が既にあれば何もしない */
async function addPosts({ key, restaurantId }: Shop, password: string): Promise<number> {
	const base = `${required("API_BASE_URL").replace(/\/$/, "")}/v1`;
	const clientOf = async (email: string) => {
		const token = await signIn(email, password);
		return async <T>(method: string, path: string, body?: unknown): Promise<T> => {
			const response = await fetch(`${base}${path}`, {
				method,
				headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
				body: body === undefined ? undefined : JSON.stringify(body),
			});
			const text = await response.text();
			if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
			return JSON.parse(text).data as T;
		};
	};
	const read = await clientOf(POSTS[0].creator.email);
	const { data: posts } = await read<QueryRestaurantDishMediaResponse>(
		"GET",
		`/restaurants/${restaurantId}/dish-media`,
	);
	if (posts.some(({ dish_media }) => dish_media.sponsorship)) return 0;
	for (const { creator, photo, dish, isOptedOut } of POSTS) {
		const call = await clientOf(creator.email);
		const { putUrl, objectPath } = await call<CreateUserUploadSignedUrlResponse>("POST", "/user-uploads/signed-url", {
			mimeType: "image/webp",
			baseFileName: photo,
		});
		const sent = await fetch(putUrl, {
			method: "PUT",
			headers: { "content-type": "image/webp" },
			body: new Uint8Array(picture(photo)),
		});
		if (!sent.ok) throw new Error(`投稿の写真を送れません: ${sent.status}`);
		const { id: dishId } = await call<CreateDishResponse>("POST", "/dishes", {
			restaurantId,
			dishCategoryId: postCategoryIdOf(dish),
		});
		await call("POST", "/dish-media", {
			dishId,
			mediaPath: objectPath,
			thumbnailPath: objectPath,
			mediaType: "image",
			...(isOptedOut !== null && { campaign: { id: campaignIdOf(key, "active"), isOptedOut } }),
		});
	}
	return POSTS.length;
}

async function main(): Promise<void> {
	const [owner] = MEMBERS;
	const password = required("SEED_LOGIN_PASSWORD");
	const token = await signIn(owner.email, password);
	for (const shop of SHOPS) {
		const { items, courses, photos } = await addPhotos(shop, token);
		console.log(`${shop.name}: 品 ${items}・コース ${courses}・店の写真 ${photos} に付けました`);
	}
	const [shop] = SHOPS;
	console.log(`${shop.name}: 投稿の募集に ${await addPosts(shop, password)} 件投稿しました`);
}

main().catch((error: Error) => {
	console.error(`::error::${error.message}`);
	process.exit(1);
});
