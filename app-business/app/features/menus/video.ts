/**
 * #2246 料理に登録する動画の検査・表紙の作成・送信。
 *
 * 【設計】
 * - 種類・容量・長さは、選択した時点で端末が検査する。500MB を送信した後に «長すぎる» と分かる状態を作らない。
 *   同じ条件は API も検査する（MENU_VIDEO_INVALID）。
 * - 動画のファイルは署名付き URL へ直接送信する。進捗を表示するため、fetch ではなく XMLHttpRequest を使う。
 * - 表紙は端末で 1 場面を切り出し、写真と同じ経路で送信する（9:16 の切り抜きは API が行う）。
 */
import type { MenuVideoProblem, MenuVideoUpload, UploadedMenuPhoto } from "@shared/contracts/storeMedia";
import { MENU_VIDEO } from "@shared/domain/menu";
import { apiFetch, storePath } from "../../lib/api";
import { sendImage } from "../photos/upload";

type VideoType = (typeof MENU_VIDEO.contentTypes)[number];
export type VideoProblem = MenuVideoProblem | "unreadable";
/** 登録できない動画。同じファイルを再送信しても結果は変わらない */
export class VideoProblemError extends Error {
	constructor(readonly problem: VideoProblem) {
		super(problem);
	}
}

const BY_EXTENSION: Readonly<Record<string, VideoType>> = {
	mp4: "video/mp4",
	m4v: "video/mp4",
	mov: "video/quicktime",
};
const extensionOf = (file: Pick<File, "name">) => file.name.toLowerCase().split(".").at(-1) ?? "";
/** 登録できる動画の種類。端末によっては種類が空になるため、拡張子でも判定する。登録できなければ null */
export function videoTypeOf(file: Pick<File, "name" | "type">): VideoType | null {
	const type = MENU_VIDEO.contentTypes.find((known) => known === file.type);
	return type ?? (file.type === "" ? (BY_EXTENSION[extensionOf(file)] ?? null) : null);
}
export const isVideoFile = (file: Pick<File, "name" | "type">) =>
	file.type.startsWith("video/") || (file.type === "" && extensionOf(file) in BY_EXTENSION);

/** 種類と容量。ファイルを開く前に分かるもの */
export function problemOfFile(file: Pick<File, "name" | "type" | "size">): VideoProblem | null {
	if (videoTypeOf(file) === null) return "unsupported";
	return file.size > MENU_VIDEO.maxBytes ? "too_large" : null;
}

/** 読み取れない形式では、読み込みの完了もエラーも通知されないことがある */
const READ_TIMEOUT_MS = 20_000;
/** 表紙に使う場面。先頭は暗転していることが多い */
const COVER_AT_S = 1;
const COVER_EDGE = 1920;

const once = (video: HTMLVideoElement, event: "loadedmetadata" | "seeked") =>
	new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => reject(new VideoProblemError("unreadable")), READ_TIMEOUT_MS);
		video.addEventListener(event, () => (clearTimeout(timer), resolve()), { once: true });
		video.addEventListener("error", () => (clearTimeout(timer), reject(new VideoProblemError("unreadable"))), {
			once: true,
		});
	});

/** 長さを検査し、表紙の画像を作る */
export async function readVideo(url: string): Promise<{ durationMs: number; cover: Blob }> {
	const video = document.createElement("video");
	video.muted = true;
	video.playsInline = true;
	video.preload = "auto";
	const loaded = once(video, "loadedmetadata");
	video.src = url;
	video.load();
	try {
		await loaded;
		const durationMs = Math.round(video.duration * 1000);
		if (!Number.isFinite(durationMs) || video.videoWidth === 0) throw new VideoProblemError("unreadable");
		if (durationMs > MENU_VIDEO.maxDurationMs) throw new VideoProblemError("too_long");
		const moved = once(video, "seeked");
		video.currentTime = Math.min(COVER_AT_S, video.duration / 2);
		await moved;
		const scale = Math.min(1, COVER_EDGE / Math.max(video.videoWidth, video.videoHeight));
		const canvas = document.createElement("canvas");
		canvas.width = Math.round(video.videoWidth * scale);
		canvas.height = Math.round(video.videoHeight * scale);
		canvas.getContext("2d")!.drawImage(video, 0, 0, canvas.width, canvas.height);
		const cover = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
		if (!cover) throw new VideoProblemError("unreadable");
		return { durationMs, cover };
	} finally {
		video.removeAttribute("src");
		video.load();
	}
}

/** 署名付き URL へ送信する。中断した場合と失敗した場合は例外にする */
export function putFile(
	url: string,
	file: Blob,
	contentType: string,
	{ onProgress, signal }: { onProgress: (percent: number) => void; signal: AbortSignal },
): Promise<void> {
	return new Promise((resolve, reject) => {
		const request = new XMLHttpRequest();
		const fail = () => reject(new Error("VIDEO_NOT_SENT"));
		request.open("PUT", url);
		request.setRequestHeader("Content-Type", contentType);
		request.upload.onprogress = ({ loaded, total }) => total > 0 && onProgress(Math.floor((loaded / total) * 100));
		request.onload = () => (request.status >= 200 && request.status < 300 ? resolve() : fail());
		request.onerror = fail;
		request.onabort = fail;
		signal.addEventListener("abort", () => request.abort(), { once: true });
		if (signal.aborted) return fail();
		request.send(file);
	});
}

export type SentVideo = { videoPath: string; uploadPath: string };
/** 検査 → 表紙の送信 → 動画の送信。途中の結果は onStep で画面へ渡す */
export async function sendVideo(
	storeId: string,
	source: { file: File; url: string },
	{
		onStep,
		signal,
	}: { onStep: (step: { durationMs?: number; coverUrl?: string; progress?: number }) => void; signal: AbortSignal },
): Promise<SentVideo> {
	const problem = problemOfFile(source.file);
	if (problem) throw new VideoProblemError(problem);
	const contentType = videoTypeOf(source.file)!;
	const { durationMs, cover } = await readVideo(source.url);
	onStep({ durationMs });
	const { uploadPath, previewUrl } = await sendImage<UploadedMenuPhoto>(
		storePath(storeId, "/media/menu-photos"),
		cover,
	);
	onStep({ coverUrl: previewUrl });
	const { videoPath, uploadUrl } = await apiFetch<MenuVideoUpload>(storePath(storeId, "/media/menu-videos"), {
		method: "POST",
		body: { contentType, byteSize: source.file.size },
		signal,
	});
	await putFile(uploadUrl, source.file, contentType, { onProgress: (progress) => onStep({ progress }), signal });
	return { videoPath, uploadPath };
}

/** «0:18» */
export const durationText = (ms: number) => {
	const seconds = Math.max(0, Math.round(ms / 1000));
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};
