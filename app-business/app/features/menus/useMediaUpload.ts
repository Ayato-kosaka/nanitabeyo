import type { UploadedMenuPhoto } from "@shared/contracts/storeMedia";
import { MAX_MENU_MEDIA } from "@shared/domain/menu";
import type { Focal } from "@shared/domain/storeImage";
import { useEffect, useRef, useState } from "react";
import { isApiError, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { failureText } from "../photos/failure";
import { failureMessages } from "../photos/messages";
import { sendImage } from "../photos/upload";
import { chosenPhoto, chosenVideo, videoRoom, type DraftMedia, type DraftVideo, type PhotoSource } from "./itemDraft";
import { menuMessages } from "./messages";
import { isVideoFile, sendVideo, VideoProblemError } from "./video";

/** 通信速度の遅い回線で全件を同時に送信すると、どれも完了しないまま時間切れになる */
const PARALLEL = 2;
export type DropReason = "room" | "video" | "type";
type Change = (update: (media: readonly DraftMedia[]) => readonly DraftMedia[]) => void;

/**
 * 選択したファイルから登録できるものを受け取る。受け取らなかった数と理由は、必ず画面に表示する。
 * 種類が分からないファイルは写真として受け取り、読み取れるかどうかは送信の結果で判定する（端末によっては、
 * HEIC の写真の種類が空になる）。
 */
export function pickMedia(
	files: Iterable<File>,
	current: readonly DraftMedia[],
): { media: DraftMedia[]; dropped: number; reason: DropReason | null } {
	const picked: DraftMedia[] = [];
	let reason: DropReason | null = null;
	let dropped = 0;
	const drop = (why: DropReason) => {
		dropped += 1;
		reason ??= why;
	};
	for (const file of files) {
		const isVideo = isVideoFile(file);
		if (!isVideo && file.type !== "" && !file.type.startsWith("image/")) drop("type");
		else if (current.length + picked.length >= MAX_MENU_MEDIA) drop("room");
		else if (isVideo && videoRoom([...current, ...picked]) === 0) drop("video");
		else picked.push(isVideo ? chosenVideo(file) : chosenPhoto(file));
	}
	return { media: picked, dropped, reason };
}

/**
 * 写真・動画の送信。選択した時点で送信を始め、保存するまで料理には登録しない。
 * 写真の切り抜きは API が行う（端末によって仕上がりが変わらないように）。ここで決めるのは位置だけ。
 */
export function useMediaUpload(media: readonly DraftMedia[], onChange: Change) {
	const t = useT(menuMessages);
	const failure = useT(failureMessages);
	const { store } = useStore();
	const [dropped, setDropped] = useState<{ count: number; reason: DropReason } | null>(null);
	const urls = useRef(new Set<string>());
	const sending = useRef(new Map<string, AbortController>());
	useEffect(() => {
		const [made, running] = [urls.current, sending.current];
		return () => {
			running.forEach((controller) => controller.abort());
			made.forEach((url) => URL.revokeObjectURL(url));
		};
	}, []);

	/** 同じ素材の、同じ送信の結果だけを反映する（送信中に位置を変更した場合の、古い結果を使わない） */
	const patch = (key: string, isCurrent: (media: DraftMedia) => boolean, part: (media: DraftMedia) => DraftMedia) =>
		onChange((all) => all.map((one) => (one.key === key && isCurrent(one) ? part(one) : one)));

	const sendPhoto = async (key: string, source: PhotoSource) => {
		const update = (part: Partial<DraftMedia>) =>
			patch(
				key,
				(one) => one.source === source,
				(one) => ({ ...one, ...part }),
			);
		try {
			const uploaded = await sendImage<UploadedMenuPhoto>(storePath(store.id, "/media/menu-photos"), source.file, {
				x: String(source.focal.x),
				y: String(source.focal.y),
			});
			update({
				input: { uploadPath: uploaded.uploadPath },
				url: uploaded.previewUrl,
				error: null,
				warnings: uploaded.warnings,
			});
		} catch (cause) {
			update({ error: failureText(cause, failure) });
		}
	};
	const sendFilm = async (key: string, source: NonNullable<DraftVideo["source"]>) => {
		const update = (part: Partial<DraftMedia>, video: Partial<DraftVideo> = {}) =>
			patch(
				key,
				(one) => one.video?.source === source,
				(one) => ({ ...one, ...part, video: { ...one.video!, ...video } }),
			);
		const controller = new AbortController();
		sending.current.set(key, controller);
		try {
			const sent = await sendVideo(store.id, source, {
				signal: controller.signal,
				onStep: ({ coverUrl, ...video }) => update(coverUrl ? { url: coverUrl } : {}, video),
			});
			update({ input: sent, error: null }, { videoPath: sent.videoPath, progress: 100 });
		} catch (cause) {
			if (controller.signal.aborted) return;
			if (cause instanceof VideoProblemError)
				return update({ error: t(`video_${cause.problem}`) }, { problem: cause.problem });
			update({ error: isApiError(cause) ? failureText(cause, failure) : t("videoSendFailed") });
		} finally {
			sending.current.delete(key);
		}
	};
	const send = (one: DraftMedia) => {
		if (one.source) return sendPhoto(one.key, one.source);
		if (one.video?.source) return sendFilm(one.key, one.video.source);
	};

	const add = async (files: Iterable<File>) => {
		const picked = pickMedia(files, media);
		setDropped(picked.reason && { count: picked.dropped, reason: picked.reason });
		for (const { source, video } of picked.media) {
			const url = source?.url ?? video?.source?.url;
			if (url) urls.current.add(url);
		}
		onChange((all) => [...all, ...picked.media]);
		// 動画は時間がかかる。写真の送信を待たせない
		const photos = picked.media.filter(({ video }) => !video);
		const films = picked.media.filter(({ video }) => video);
		const work = async () => {
			for (let one = photos.shift(); one; one = photos.shift()) await send(one);
		};
		await Promise.all([...films.map(send), ...Array.from({ length: PARALLEL }, work)]);
	};
	/** 失敗した送信のやり直しと、写真の表示範囲の変更 */
	const resend = (key: string, focal?: Focal) => {
		const one = media.find((row) => row.key === key);
		if (!one) return;
		const next: DraftMedia = {
			...one,
			url: null,
			input: null,
			error: null,
			source: one.source && { ...one.source, focal: focal ?? one.source.focal },
			video: one.video && { ...one.video, source: one.video.source && { ...one.video.source }, progress: 0 },
		};
		onChange((all) => all.map((row) => (row.key === key ? next : row)));
		void send(next);
	};
	const remove = (key: string) => {
		sending.current.get(key)?.abort();
		setDropped(null);
		onChange((all) => all.filter((row) => row.key !== key));
	};
	return { add, resend, remove, dropped };
}
