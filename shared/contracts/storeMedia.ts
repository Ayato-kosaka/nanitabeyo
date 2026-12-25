/**
 * #2197 店舗の写真と、料理の写真・動画、コース・お知らせに付ける画像の入出力。
 *
 * 【設計】
 * - 料理の写真と動画は «料理» に付ける（`POST media/menu-photos`・`POST media/menu-videos`）。一般向けアプリの
 *   投稿と同じ表に入り、店舗提案に表示する。`photos` は外観・内観などの任意の写真で、店舗提案には表示しない。
 * - 画像は 1 枚ずつ、中身そのものを本文にして送る（`Content-Type: image/*`）。回線が切れても、
 *   受信済みの写真は残り、残りだけを再送できる。向き・大きさはサーバーがそろえる。
 * - 動画は容量が大きいため、発行した URL へ端末から直接送る。容量・形式・長さは、料理の保存時にサーバーが検査する。
 * - «代表の 1 枚» は同じ画像を指すもう 1 行。元の写真の種類（外観・料理…）は変わらず、
 *   ピント位置も別に持てる（細長い枠に表示するため、ほかの枠と残したい範囲が異なる）。
 */
import { z } from "zod";
import { MENU_VIDEO } from "../domain/menu";
import type { StoreImage } from "../domain/storeImage";
import { idSchema, optionalTextSchema } from "./common";

export const PHOTO_KINDS = ["cover", "exterior", "interior", "staff", "other"] as const;
export type PhotoKind = (typeof PHOTO_KINDS)[number];
/** 店舗が選べる種類。cover は «代表にする» の操作だけが作る */
export const CHOOSABLE_PHOTO_KINDS = ["exterior", "interior", "staff", "other"] as const;

/** 送ってよい形。iPhone の HEIC は、写真を選んだ時にブラウザが JPEG に直す */
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif"] as const;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** 1 店舗の写真の数 */
export const MAX_PHOTOS = 300;

/** 使用できるが、店舗に知らせること。登録は拒否しない */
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
/** 料理の保存に `media: [{ uploadPath }]` として渡すまで、どこにも表示しない。動画の表紙の画像にも使う */
export type UploadedMenuPhoto = {
	uploadPath: string;
	previewUrl: string;
	width: number;
	height: number;
	warnings: readonly ImageWarning[];
};

/** `POST media/menu-videos`。返した uploadUrl へ、同じ Content-Type で PUT する */
export const menuVideoInput = z.object({
	contentType: z.enum(MENU_VIDEO.contentTypes),
	byteSize: z.number().int().min(1).max(MENU_VIDEO.maxBytes),
});
/** 送信後、料理の保存に `media: [{ videoPath, uploadPath }]` として渡す */
export type MenuVideoUpload = { videoPath: string; uploadUrl: string; expiresMs: number };
/** 動画を登録できない理由（MENU_VIDEO_INVALID の details.reason） */
export const MENU_VIDEO_PROBLEMS = ["not_found", "too_large", "unsupported", "too_long", "too_many"] as const;
export type MenuVideoProblem = (typeof MENU_VIDEO_PROBLEMS)[number];

export type StorePhoto = {
	id: string;
	kind: PhotoKind;
	image: StoreImage;
	width: number | null;
	height: number | null;
	caption: string | null;
	/** お客様に表示しているか */
	isPublished: boolean;
	sortOrder: number;
	createdMs: number;
};
/** `GET photos` */
export type PhotoList = {
	photos: readonly StorePhoto[];
	/** 店舗認証が済むまで、isPublished でもお客様に表示しない */
	canPublish: boolean;
	isLinked: boolean;
};
/** `POST photos?id=&kind=`（本文は画像） */
export const createPhotoQuery = z.object({ id: idSchema, kind: z.enum(CHOOSABLE_PHOTO_KINDS) });
export type CreatedPhoto = { photo: StorePhoto; warnings: readonly ImageWarning[] };

const percent = z.number().min(0).max(100);
export const focalSchema = z.object({ x: percent, y: percent });
/** `PUT photos/cover`。focal は代表の 1 枚だけに適用する */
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
