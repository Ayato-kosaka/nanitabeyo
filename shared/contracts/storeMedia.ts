/**
 * #2197 店の写真と、品目・コース・お知らせに付ける画像の入出力。
 *
 * 【設計】
 * - 料理の写真は «メニューの品目» に付ける（`POST media/menu-photos`）。一般向けアプリの投稿と同じ表に入り、
 *   店舗提案に表示される。`photos` は外観・内観などの任意の写真で、店舗提案には出ない。
 * - 画像は 1 枚ずつ、中身そのものを本文にして送る（`Content-Type: image/*`）。回線が切れても、
 *   届いた写真は残り、残りだけを送り直せる。向き・大きさはサーバーがそろえる。
 * - «代表の 1 枚» は同じ画像を指すもう 1 行。元の写真の種類（外観・料理…）は変わらず、
 *   ピント位置も別に持てる（細長い枠に出すので、ほかの枠と残したい所が違う）。
 */
import { z } from "zod";
import type { StoreImage } from "../domain/storeImage";
import { idSchema, optionalTextSchema } from "./common";

export const PHOTO_KINDS = ["cover", "exterior", "interior", "staff", "other"] as const;
export type PhotoKind = (typeof PHOTO_KINDS)[number];
/** 店が選べる種類。cover は «代表にする» の操作だけが作る */
export const CHOOSABLE_PHOTO_KINDS = ["exterior", "interior", "staff", "other"] as const;

/** 送ってよい形。iPhone の HEIC は、写真を選んだ時にブラウザが JPEG に直す */
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif"] as const;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** 1 店の写真の数 */
export const MAX_PHOTOS = 300;

/** 使えるが、店に知らせたいこと。止めはしない */
export const IMAGE_WARNINGS = ["small", "blurry", "dark"] as const;
export type ImageWarning = (typeof IMAGE_WARNINGS)[number];

/** `POST media/images`。コース・お知らせに付ける画像を置く。返した `image.path` を保存に使う */
export type UploadedImage = {
	image: StoreImage;
	width: number;
	height: number;
	warnings: readonly ImageWarning[];
};
const cropPosition = z.coerce.number().min(0).max(100).default(50);
/** `POST media/menu-photos?x=&y=`（本文は画像）。縦長 9:16 に切り抜く。x・y は残す位置で、CSS の object-position と同じ */
export const menuPhotoQuery = z.object({ x: cropPosition, y: cropPosition });
/** 品目の保存に `photos: [{ uploadPath }]` として渡すまで、どこにも表示されない */
export type UploadedMenuPhoto = {
	uploadPath: string;
	previewUrl: string;
	width: number;
	height: number;
	warnings: readonly ImageWarning[];
};

export type StorePhoto = {
	id: string;
	kind: PhotoKind;
	image: StoreImage;
	width: number | null;
	height: number | null;
	caption: string | null;
	/** お客さんに見せているか */
	isPublished: boolean;
	sortOrder: number;
	createdMs: number;
};
/** `GET photos` */
export type PhotoList = {
	photos: readonly StorePhoto[];
	/** 店舗認証が済むまで、isPublished でも客には出ない */
	canPublish: boolean;
	isLinked: boolean;
};
/** `POST photos?id=&kind=`（本文は画像） */
export const createPhotoQuery = z.object({ id: idSchema, kind: z.enum(CHOOSABLE_PHOTO_KINDS) });
export type CreatedPhoto = { photo: StorePhoto; warnings: readonly ImageWarning[] };

const percent = z.number().min(0).max(100);
export const focalSchema = z.object({ x: percent, y: percent });
/** `PUT photos/cover`。focal は代表の 1 枚だけに効く */
export const coverInput = z.object({ photoId: idSchema, focal: focalSchema.optional() });
/** `PATCH photos/:photoId` */
export const updatePhotoInput = z
	.object({
		kind: z.enum(CHOOSABLE_PHOTO_KINDS),
		caption: optionalTextSchema(200),
		isPublished: z.boolean(),
		focal: focalSchema,
	})
	.partial();
export type UpdatePhotoInput = z.input<typeof updatePhotoInput>;
