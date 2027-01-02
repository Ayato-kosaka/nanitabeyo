/**
 * #2197 / #2246 見本の 3 店舗の料理・コース・店舗ページに、写真と動画を登録する。使い方は ../README.md。
 * #2280 募集中の見本の店舗には、見本の投稿者として投稿もする。一般向けの画面で «PR» を確認するため。
 *
 *   seed.sh photos <写真のフォルダ>
 *
 * | 環境変数 | 意味 |
 * | --- | --- |
 * | API_BASE_URL | 開発環境の API |
 * | SUPABASE_URL / SUPABASE_ANON_KEY | ログインするプロジェクト |
 * | SEED_LOGIN_PASSWORD | 見本のログインのパスワード（logins で使った値） |
 * | SEED_ACCESS_TOKEN | 手元の API に送るときの鍵。指定すると、上の 3 つは不要 |
 *
 * 【設計】
 * - Storage へ直接は置かず、店の画面と同じ API へ送る。大きさ・向き・置き場所・権限が本物と同じになる。
 * - 写真は AI の生成画像で、リポジトリには入れない。見本の店舗だけに使う（実在の店舗の料理として表示しない）。
 * - 既に写真がある料理・コース・店舗は対象にしない。店舗の画面で変更した写真を元に戻さない。
 * - 動画は、写真と同じ名前の mp4 がフォルダにある料理だけに登録する。
 * - 分析の画面に出る投稿の写真は、料理の写真と同じもの。store を次に実行したときに付く。
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CourseList } from "@shared/contracts/courses";
import type { MenuCatalog, MenuMediaInput } from "@shared/contracts/menus";
import type {
	CreatedPhoto,
	MenuVideoUpload,
	PhotoList,
	UploadedImage,
	UploadedMenuPhoto,
} from "@shared/contracts/storeMedia";
import type {
	CreateDishResponse,
	CreateUserUploadSignedUrlResponse,
	QueryRestaurantDishMediaResponse,
} from "@shared/v1/res";
import { required, signIn } from "./auth";
import { campaignIdOf, CREATORS, MEMBERS, postCategoryIdOf, seedId } from "./ids";
import { DISHES, itemId, MENUS, STORE_PHOTOS } from "./menu";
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
	/** 動画のファイルを保存先へ直接送り、料理の登録に渡す値を返す */
	const uploadVideo = async (name: string, coverPath: string): Promise<MenuMediaInput[]> => {
		const file = join(directory, `${name}.mp4`);
		if (!existsSync(file)) return [];
		const body = readFileSync(file);
		const type = { contentType: "video/mp4" as const };
		const { videoPath, uploadUrl } = await call<MenuVideoUpload>("POST", "/media/menu-videos", {
			...type,
			byteSize: body.length,
		});
		const sent = await fetch(uploadUrl, {
			method: "PUT",
			headers: { "content-type": type.contentType },
			body: new Uint8Array(body),
		});
		if (!sent.ok) throw new Error(`料理の動画を送信できません: ${sent.status}`);
		return [{ videoPath, uploadPath: coverPath }];
	};
	const done = { items: 0, courses: 0, photos: 0 };

	const { items } = await call<MenuCatalog>("GET", "/menu-items");
	// 写真は、料理の種類を設定した料理にだけ登録できる
	const plain = new Set(items.filter((item) => item.media.length === 0 && item.dishCategory).map((item) => item.id));
	const changes: { id: string; set: { media: MenuMediaInput[] } }[] = [];
	for (const { name, photo } of Object.values(MENUS[shop.key]).flat()) {
		const id = itemId(shop, name);
		if (!photo || !plain.has(id)) continue;
		const upload = () => call<UploadedMenuPhoto>("POST", "/media/menu-photos", picture(photo));
		const { uploadPath } = await upload();
		const video = await uploadVideo(photo, uploadPath);
		// 表紙に使った画像は、写真としては登録できない。写真の分をもう一度送る
		const photoPath = video.length > 0 ? (await upload()).uploadPath : uploadPath;
		changes.push({ id, set: { media: [{ uploadPath: photoPath }, ...video] } });
	}
	if (changes.length > 0) await call("PATCH", "/menu-items", { items: changes });
	done.items = changes.length;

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

/**
 * 参加・報酬を受け取らない・受け取りの登録なし。どれも «PR» と表示される。
 * isLinked は、投稿者が店舗の料理を選択した投稿。
 */
const POSTS = [
	{ creator: CREATORS[0], photo: "d-sashimi", dish: "sashimi", isOptedOut: false, isLinked: true },
	{ creator: CREATORS[1], photo: "d-nabe", dish: "nabe", isOptedOut: true, isLinked: true },
	{ creator: CREATORS[5], photo: "d-yakitori", dish: "yakitori", isOptedOut: null, isLinked: false },
] as const;

/** 一般向けのアプリと同じ API で投稿する。«PR» の付いた投稿が既にあれば何もしない */
async function addPosts(shop: Shop, ownerToken: string, password: string): Promise<number> {
	const { key, restaurantId } = shop;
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
	const { items } = await client(ownerToken, shop)<MenuCatalog>("GET", "/menu-items");
	for (const { creator, photo, dish, isOptedOut, isLinked } of POSTS) {
		// 料理の種類が同じ投稿だけを、店舗の料理に関連付けられる
		const item = items.find((one) => one.id === itemId(shop, DISHES[dish].name));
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
			dishCategoryId: item?.dishCategory?.id ?? postCategoryIdOf(dish),
		});
		await call("POST", "/dish-media", {
			dishId,
			mediaPath: objectPath,
			thumbnailPath: objectPath,
			mediaType: "image",
			...(isLinked && item && { menuItemId: item.id }),
			...(isOptedOut !== null && { campaign: { id: campaignIdOf(key, "active"), isOptedOut } }),
		});
	}
	return POSTS.length;
}

async function main(): Promise<void> {
	const [owner] = MEMBERS;
	const password = required("SEED_LOGIN_PASSWORD");
	const token = process.env.SEED_ACCESS_TOKEN ?? (await signIn(owner.email, password));
	for (const shop of SHOPS) {
		const { items, courses, photos } = await addPhotos(shop, token);
		console.log(`${shop.name}: 料理 ${items} 件・コース ${courses} 件・店舗の写真 ${photos} 件を登録しました`);
	}
	const [shop] = SHOPS;
	console.log(`${shop.name}: 投稿の募集に ${await addPosts(shop, token, password)} 件投稿しました`);
}

main().catch((error: Error) => {
	console.error(`::error::${error.message}`);
	process.exit(1);
});
