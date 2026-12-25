import { MAX_READING_PHOTOS, type MenuReading } from "@shared/contracts/menuReading";
import { toReadingRows } from "@shared/domain/menuReading";
import { useCallback, useEffect, useRef, useState } from "react";
import { isApiError, storePath } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { failureText } from "../../photos/failure";
import { failureMessages } from "../../photos/messages";
import { pickImages } from "../../photos/pick";
import { sendImage } from "../../photos/upload";
import { toDraftRow, type DraftRow } from "./draft";
import { readingMessages } from "./messages";

export type ReadingPhoto = {
	id: string;
	/** 0 から。画面には +1 で出す */
	page: number;
	/** null なら、画面を読み込み直した後（写真そのものは残さない） */
	url: string | null;
	state: "waiting" | "reading" | "done" | "failed";
	error?: string;
	itemCount?: number;
	problem?: MenuReading["reading"]["problem"];
	warnings: MenuReading["warnings"];
};
type Saved = { photos: ReadingPhoto[]; rows: DraftRow[]; isSample: boolean; menuId: string };

const PARALLEL = 2;
const emptyState = (): Saved => ({ photos: [], rows: [], isSample: false, menuId: crypto.randomUUID() });
const keyOf = (storeId: string) => `nb-menu-reading-${storeId}`;
function restore(storeId: string): Saved {
	try {
		const saved = JSON.parse(sessionStorage.getItem(keyOf(storeId)) ?? "null") as Saved | null;
		if (saved && Array.isArray(saved.rows)) return saved;
	} catch {
		// 読めなければ、最初から
	}
	return emptyState();
}

/**
 * 写真の読み取りと、確認中の内容。
 *
 * 【設計】読み取った行はこのタブに残す。確認の途中で別の画面を見に行っても、読み取りからやり直しにしない
 * （読み取りには 1 日の上限がある）。写真は残さない。
 */
export function useReading() {
	const { store } = useStore();
	const t = useT(readingMessages);
	const failure = useT(failureMessages);
	const [state, setState] = useState<Saved>(() => restore(store.id));
	/** 直前に選択したうち、追加できなかった数 */
	const [dropped, setDropped] = useState(0);
	const files = useRef(new Map<string, File>());
	const urls = useRef(new Set<string>());
	useEffect(() => {
		const made = urls.current;
		return () => made.forEach((url) => URL.revokeObjectURL(url));
	}, []);
	useEffect(() => {
		try {
			// 途中の写真は、読み込み直すと続けられない
			const photos = state.photos.filter((photo) => photo.state === "done").map((photo) => ({ ...photo, url: null }));
			if (state.rows.length === 0) sessionStorage.removeItem(keyOf(store.id));
			else sessionStorage.setItem(keyOf(store.id), JSON.stringify({ ...state, photos }));
		} catch {
			// 保存できない端末でも、この画面の間は続けられる
		}
	}, [state, store.id]);

	const patch = useCallback(
		(id: string, part: Partial<ReadingPhoto>) =>
			setState((now) => ({
				...now,
				photos: now.photos.map((photo) => (photo.id === id ? { ...photo, ...part } : photo)),
			})),
		[],
	);
	const read = useCallback(
		async (targets: readonly ReadingPhoto[]) => {
			const queue = [...targets];
			const work = async () => {
				for (let photo = queue.shift(); photo; photo = queue.shift()) {
					const { id, page } = photo;
					const file = files.current.get(id);
					if (!file) continue;
					patch(id, { state: "reading", error: undefined });
					try {
						const result = await sendImage<MenuReading>(storePath(store.id, "/menu-readings"), file, {
							page: String(page % MAX_READING_PHOTOS),
						});
						setState((now) => {
							const others = now.rows.filter((row) => row.page !== page);
							const added = toReadingRows(
								[{ page, reading: result.reading }],
								result.tax,
								() => crypto.randomUUID(),
								others,
							);
							return {
								...now,
								isSample: now.isSample || result.isSample,
								// 先に終わった写真から入るので、写真の順に並べ直す
								rows: [...others, ...added.map(toDraftRow)].sort((a, b) => a.page - b.page),
								photos: now.photos.map((row) =>
									row.id === id
										? {
												...row,
												state: "done",
												itemCount: added.length,
												problem: result.reading.problem,
												warnings: result.warnings,
											}
										: row,
								),
							};
						});
					} catch (error) {
						const code = isApiError(error) ? error.code : null;
						patch(id, {
							state: "failed",
							error:
								code === "TOO_MANY_REQUESTS"
									? t("dailyLimit")
									: code === "SERVICE_UNAVAILABLE" || code === "NOT_CONFIGURED"
										? t("unavailable")
										: failureText(error, failure),
						});
					}
				}
			};
			await Promise.all(Array.from({ length: PARALLEL }, work));
		},
		[failure, patch, store.id, t],
	);
	const add = useCallback(
		(chosen: Iterable<File>) => {
			const used = state.photos.length;
			const nextPage = Math.max(-1, ...state.photos.map((photo) => photo.page)) + 1;
			const picked = pickImages(chosen, MAX_READING_PHOTOS - used);
			setDropped(picked.dropped);
			const added = picked.images.map((file, index): ReadingPhoto => {
				const id = crypto.randomUUID();
				const url = URL.createObjectURL(file);
				files.current.set(id, file);
				urls.current.add(url);
				return { id, page: nextPage + index, url, state: "waiting", warnings: [] };
			});
			if (added.length === 0) return;
			setState((now) => ({ ...now, photos: [...now.photos, ...added] }));
			void read(added);
		},
		[read, state.photos],
	);
	return {
		...state,
		dropped,
		isReading: state.photos.some((photo) => photo.state === "waiting" || photo.state === "reading"),
		add,
		retry: (photo: ReadingPhoto) => void read([photo]),
		removePhoto: (photo: ReadingPhoto) =>
			setState((now) => ({
				...now,
				photos: now.photos.filter((row) => row.id !== photo.id),
				rows: now.rows.filter((row) => row.page !== photo.page),
			})),
		setRows: (update: (rows: readonly DraftRow[]) => DraftRow[]) =>
			setState((now) => ({ ...now, rows: update(now.rows) })),
		reset: () => {
			files.current.clear();
			setDropped(0);
			setState(emptyState());
		},
	};
}
export type Reading = ReturnType<typeof useReading>;
