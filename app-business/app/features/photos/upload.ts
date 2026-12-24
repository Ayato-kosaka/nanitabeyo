import { IMAGE_TYPES, type UploadedImage } from "@shared/contracts/storeMedia";
import { apiFetch, storePath } from "../../lib/api";

/** 送る前にここまで縮める。サーバーは 2048 までしか持たないので、これより大きく送っても待たせるだけ */
const MAX_EDGE = 2560;
const SMALL_ENOUGH_BYTES = 1_500_000;

/** この端末では開けない画像（壊れている・ブラウザが知らない形） */
export class UnreadableImageError extends Error {}

/**
 * スマホの写真は 1 枚 5〜12MB ある。店の回線で 20 枚送ると終わらないので、端末で縮めてから送る。
 * 縮めた写真からは、撮った場所の記録も消える。
 */
export async function prepareImage(file: Blob): Promise<Blob> {
	const isAccepted = (IMAGE_TYPES as readonly string[]).includes(file.type);
	if (isAccepted && file.size <= SMALL_ENOUGH_BYTES) return file;
	try {
		const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
		const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
		const canvas = document.createElement("canvas");
		canvas.width = Math.round(bitmap.width * scale);
		canvas.height = Math.round(bitmap.height * scale);
		canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		bitmap.close();
		const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
		if (blob) return blob;
	} catch {
		// 端末で開けなくても、サーバーが開ける形ならそのまま送る
	}
	if (isAccepted) return file;
	throw new UnreadableImageError();
}

/** 1 枚に 2 分まで。混んだ店の回線でも、切れたのか遅いのかを取り違えない */
const UPLOAD_TIMEOUT_MS = 120_000;
export async function sendImage<T>(path: string, file: Blob, query?: Record<string, string>): Promise<T> {
	return apiFetch<T>(path, {
		method: "POST",
		query,
		body: await prepareImage(file),
		timeoutMs: UPLOAD_TIMEOUT_MS,
	});
}
/** 品・コースに付ける画像を置く。どこにも付けずにやめた画像は、客からは見えない */
export const uploadImage = (storeId: string, file: Blob) =>
	sendImage<UploadedImage>(storePath(storeId, "/media/images"), file);
