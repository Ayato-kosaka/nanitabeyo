import { MAX_READING_PHOTOS, type MenuReading } from "@shared/contracts/menuReading";
import type { MenuItem, MenuSection, TaxToday } from "@shared/domain/menu";
import { toReadingRows } from "@shared/domain/menuReading";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isApiError, storePath } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { failureText } from "../../photos/failure";
import { failureMessages } from "../../photos/messages";
import { sendImage } from "../../photos/upload";
import { toDraftRow, type DraftRow } from "./draft";
import { readingMessages } from "./messages";
import type { RowsContext } from "./sources";

/** 読み取り元の 1 件。写真（PDF のページを含む）・貼り付けた文章・表のファイル */
export type Source = {
	id: string;
	/** 追加した順の番号。行の page と一致し、行がどこから読み取ったものかを示す */
	page: number;
	kind: "photo" | "text" | "table";
	label: string;
	/** 写真の画像。null は、画面を読み込み直した後（写真そのものは残さない） */
	url: string | null;
	state: "waiting" | "reading" | "done" | "failed";
	error?: string;
	itemCount?: number;
	problem?: MenuReading["reading"]["problem"];
	warnings: MenuReading["warnings"];
	/** 登録しない行があるなどの補足 */
	note?: string;
};
export type PhotoInput = { file: File; label?: string };
type Saved = { sources: Source[]; rows: DraftRow[]; isSample: boolean };

const PARALLEL = 2;
const EMPTY: Saved = { sources: [], rows: [], isSample: false };
const keyOf = (storeId: string) => `nb-dish-import-${storeId}`;
function restore(storeId: string): Saved {
	try {
		const saved = JSON.parse(sessionStorage.getItem(keyOf(storeId)) ?? "null") as Saved | null;
		if (saved && Array.isArray(saved.rows) && Array.isArray(saved.sources)) return saved;
	} catch {
		// 読み取れない場合は、最初から始める
	}
	return EMPTY;
}
const countPhotos = (sources: readonly Source[]) => sources.filter(({ kind }) => kind === "photo").length;
const nextPageOf = (sources: readonly Source[]) => Math.max(-1, ...sources.map(({ page }) => page)) + 1;

/** 登録済みの料理。読み取った料理と同じ料理名・価格のものを、重複として確認を求める */
const registeredRows = (items: readonly MenuItem[], sections: readonly MenuSection[]): DraftRow[] => {
	const names = new Map(sections.map(({ id, name }) => [id, name]));
	return items.map((item) =>
		toDraftRow({
			id: item.id,
			page: -1,
			section: names.get(item.sectionId ?? "") ?? null,
			name: item.name,
			description: null,
			price: item.priceAmount,
			lunchPrice: item.lunchPriceAmount,
			servingSlots: item.servingSlots,
			priceNote: item.priceNote,
			isAlcohol: item.isAlcohol,
			isTaxIncluded: item.priceIncludesTax,
			issues: [],
		}),
	);
};

/**
 * 写真・文章・ファイルの読み取りと、確認中の内容。
 *
 * 【設計】読み取った行はこのタブに残す。確認の途中で別の画面を表示しても、読み取りからのやり直しにしない
 * （写真の読み取りには 1 日の上限がある）。写真は残さない。
 */
export function useReading(
	catalog: { items: readonly MenuItem[]; sections: readonly MenuSection[]; tax: TaxToday } | undefined,
) {
	const { store } = useStore();
	const t = useT(readingMessages);
	const failure = useT(failureMessages);
	const [state, setState] = useState<Saved>(() => restore(store.id));
	/** 直前に選択したうち、上限を超えたため追加しなかった写真の数 */
	const [dropped, setDropped] = useState(0);
	/** PDF の変換など、時間のかかる処理の後に追加するため、最新の内容を参照する */
	const latest = useRef(state);
	useEffect(() => {
		latest.current = state;
	}, [state]);
	const files = useRef(new Map<string, File>());
	const urls = useRef(new Set<string>());
	const registered = useMemo(
		() => (catalog ? registeredRows(catalog.items, catalog.sections) : []),
		// 読み取りの途中で一覧が新しくなっても、確認済みの重複を再度確認の対象に戻さない
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[catalog === undefined],
	);
	useEffect(() => {
		const made = urls.current;
		return () => made.forEach((url) => URL.revokeObjectURL(url));
	}, []);
	useEffect(() => {
		try {
			// 途中の写真は、読み込み直すと続けられない
			const sources = state.sources.filter((source) => source.state === "done");
			const saved = { ...state, sources: sources.map((source) => ({ ...source, url: null })) };
			if (state.rows.length === 0) sessionStorage.removeItem(keyOf(store.id));
			else sessionStorage.setItem(keyOf(store.id), JSON.stringify(saved));
		} catch {
			// 保存できない端末でも、この画面を開いている間は続けられる
		}
	}, [state, store.id]);

	const patch = useCallback(
		(id: string, part: Partial<Source>) =>
			setState((now) => ({
				...now,
				sources: now.sources.map((source) => (source.id === id ? { ...source, ...part } : source)),
			})),
		[],
	);
	const read = useCallback(
		async (targets: readonly Source[]) => {
			const queue = [...targets];
			const work = async () => {
				for (let source = queue.shift(); source; source = queue.shift()) {
					const { id, page } = source;
					const file = files.current.get(id);
					if (!file) continue;
					patch(id, { state: "reading", error: undefined });
					try {
						const result = await sendImage<MenuReading>(storePath(store.id, "/menu-readings"), file, {
							page: String(page % MAX_READING_PHOTOS),
						});
						setState((now) => {
							// 読み取り中に除外された写真の結果は使わない
							if (!now.sources.some((one) => one.id === id)) return now;
							const others = now.rows.filter((row) => row.page !== page);
							const added = toReadingRows([{ page, reading: result.reading }], result.tax, () => crypto.randomUUID(), [
								...registered,
								...others,
							]);
							return {
								isSample: now.isSample || result.isSample,
								// 先に終わった写真から入るため、追加した順に並べ直す
								rows: [...others, ...added.map((row) => toDraftRow(row))].sort((a, b) => a.page - b.page),
								sources: now.sources.map((one) =>
									one.id === id
										? {
												...one,
												state: "done",
												itemCount: added.length,
												problem: result.reading.problem,
												warnings: result.warnings,
											}
										: one,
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
		[failure, patch, registered, store.id, t],
	);

	const addPhotos = (chosen: readonly PhotoInput[], overLimit = 0) => {
		const { sources } = latest.current;
		const photoCount = countPhotos(sources);
		const nextPage = nextPageOf(sources);
		const taken = chosen.slice(0, Math.max(0, MAX_READING_PHOTOS - photoCount));
		setDropped(chosen.length - taken.length + overLimit);
		const added = taken.map(({ file, label }, index): Source => {
			const id = crypto.randomUUID();
			const url = URL.createObjectURL(file);
			files.current.set(id, file);
			urls.current.add(url);
			return {
				id,
				page: nextPage + index,
				kind: "photo",
				label: label ?? t("photo", { n: photoCount + index + 1 }),
				url,
				state: "waiting",
				warnings: [],
			};
		});
		if (added.length === 0) return;
		setState((now) => ({ ...now, sources: [...now.sources, ...added] }));
		void read(added);
	};
	/** 文章・表は端末の中で読み取り、すぐに確認の表へ加える */
	const addRows = (
		{ kind, label, note }: Pick<Source, "kind" | "label" | "note">,
		readRows: (context: RowsContext) => DraftRow[],
	) => {
		if (!catalog) return 0;
		const nextPage = nextPageOf(latest.current.sources);
		const rows = readRows({ page: nextPage, tax: catalog.tax, known: [...registered, ...latest.current.rows] });
		const source: Source = {
			id: crypto.randomUUID(),
			page: nextPage,
			kind,
			label,
			note,
			url: null,
			state: "done",
			itemCount: rows.length,
			warnings: [],
		};
		setDropped(0);
		if (rows.length > 0)
			setState((now) => ({ ...now, sources: [...now.sources, source], rows: [...now.rows, ...rows] }));
		return rows.length;
	};
	const setRows = useCallback(
		(update: (rows: readonly DraftRow[]) => DraftRow[]) => setState((now) => ({ ...now, rows: update(now.rows) })),
		[],
	);
	return {
		...state,
		dropped,
		/** 追加できる写真の数 */
		room: MAX_READING_PHOTOS - countPhotos(state.sources),
		isReading: state.sources.some((source) => source.state === "waiting" || source.state === "reading"),
		addPhotos,
		addRows,
		retry: (source: Source) => void read([source]),
		removeSource: (source: Source) =>
			setState((now) => ({
				...now,
				sources: now.sources.filter((one) => one.id !== source.id),
				rows: now.rows.filter((row) => row.page !== source.page),
			})),
		setRows,
		reset: () => {
			files.current.clear();
			setDropped(0);
			setState(EMPTY);
		},
	};
}
export type Reading = ReturnType<typeof useReading>;
