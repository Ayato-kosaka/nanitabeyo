/**
 * #2194 店が上げた画像（店の写真・料理・コース・お知らせ）の置き場所。
 *
 * 【設計】`image_path` は «置き場所 + ピント位置» の 1 本の文字にする
 * （`<環境>/store-media/<店>/<画像>/x50y35`）。同じ画像を細長い枠にも正方形の枠にも出すので、
 * 切り抜いた版は持たず、画面が «ここを残す» 位置で切る。位置を直しても画像は作り直さない。
 * 実際のファイルはこの置き場所の下に大きさごとに 1 つずつあり、上書きしない（URL を長く使い回せる）。
 */
export type Focal = {
	/** 左からの位置（0〜100） */
	x: number;
	/** 上からの位置（0〜100） */
	y: number;
};
export const CENTER: Focal = { x: 50, y: 50 };

/** 長いほうの辺の長さ（px）。元が小さければ引き伸ばさない */
export const STORE_IMAGE_SIZES = { thumb: 320, medium: 960, full: 2048 } as const;
export type StoreImageSize = keyof typeof STORE_IMAGE_SIZES;

export type StoreImage = {
	/** 保存に使う値。画面はこれを送り返すだけで、中身を読まない */
	path: string;
	focal: Focal;
	thumbUrl: string;
	mediumUrl: string;
	fullUrl: string;
};

const PATH = /^([a-z]+\/store-media\/([0-9a-f-]{36})\/[0-9a-f-]{36})\/x(\d{1,3})y(\d{1,3})$/;
const clamp = (value: number) => Math.min(100, Math.max(0, Math.round(value)));

export const storeImageDirectory = (environment: string, storeId: string, imageId: string): string =>
	`${environment}/store-media/${storeId}/${imageId}`;
export const storeImageFile = (directory: string, size: StoreImageSize): string => `${directory}/${size}.webp`;

export function parseStoreImagePath(path: string): { directory: string; storeId: string; focal: Focal } | null {
	const match = PATH.exec(path);
	if (!match) return null;
	return { directory: match[1], storeId: match[2], focal: { x: clamp(Number(match[3])), y: clamp(Number(match[4])) } };
}
export const storeImagePath = (directory: string, focal: Focal = CENTER): string =>
	`${directory}/x${clamp(focal.x)}y${clamp(focal.y)}`;
/** 同じ画像のまま、ピント位置だけを変えた path */
export function withFocal(path: string, focal: Focal): string {
	const parsed = parseStoreImagePath(path);
	return parsed ? storeImagePath(parsed.directory, focal) : path;
}

/** `baseUrl` は画像の配信元（末尾の / なし）。形の違う path は «写真なし» として扱う */
export function storeImageOf(path: string | null, baseUrl: string): StoreImage | null {
	const parsed = path ? parseStoreImagePath(path) : null;
	if (!path || !parsed) return null;
	const url = (size: StoreImageSize) => `${baseUrl}/${storeImageFile(parsed.directory, size)}`;
	return { path, focal: parsed.focal, thumbUrl: url("thumb"), mediumUrl: url("medium"), fullUrl: url("full") };
}
