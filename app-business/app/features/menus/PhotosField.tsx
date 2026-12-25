import type { UploadedMenuPhoto } from "@shared/contracts/storeMedia";
import { MAX_MENU_PHOTOS } from "@shared/domain/menu";
import { closestCenter, DndContext } from "@dnd-kit/core";
import { arrayMove, rectSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { ChevronLeft, ChevronRight, Crop, ImagePlus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { storePath } from "../../lib/api";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, IconButton } from "../../ui";
import { failureText } from "../photos/failure";
import { failureMessages, photoMessages } from "../photos/messages";
import { useSortSensors } from "../photos/ReorderPhotos";
import { pickImages } from "../photos/pick";
import { sendImage } from "../photos/upload";
import { CropDialog } from "./CropDialog";
import { chosenPhoto, type DraftPhoto, type PhotoSource } from "./itemDraft";
import { menuMessages } from "./messages";

/** 通信速度の遅い回線で全部を同時に送ると、どれも終わらないまま時間切れになる */
const PARALLEL = 2;

/**
 * 品目の写真。一般向けのアプリが画面いっぱいに表示する 9:16 で、複数枚を並び順どおりに登録する。
 *
 * 【設計】選択した時点で送信し、中央で切り抜く。保存を押すまで品目には付かない。
 * 切り抜きは API が行う（端末ごとに仕上がりが変わらないように）。ここで決めるのは位置だけ。
 */
export function PhotosField({
	photos,
	error,
	onChange,
}: {
	photos: readonly DraftPhoto[];
	error: string | null;
	onChange: (update: (photos: readonly DraftPhoto[]) => readonly DraftPhoto[]) => void;
}) {
	const t = useT(menuMessages);
	const photoText = useT(photoMessages);
	const failure = useT(failureMessages);
	const errorId = useId();
	const { store } = useStore();
	const input = useRef<HTMLInputElement>(null);
	const sensors = useSortSensors();
	const [croppingKey, setCroppingKey] = useState<string | null>(null);
	/** 直前に選択したうち、追加できなかった数 */
	const [dropped, setDropped] = useState(0);
	const urls = useRef(new Set<string>());
	useEffect(() => {
		const made = urls.current;
		return () => made.forEach((url) => URL.revokeObjectURL(url));
	}, []);

	const send = async (key: string, source: PhotoSource) => {
		// 送信中に位置を変更したときは、後から届いた古い結果を使わない
		const patch = (part: Partial<DraftPhoto>) =>
			onChange((all) =>
				all.map((photo) => (photo.key === key && photo.source === source ? { ...photo, ...part } : photo)),
			);
		try {
			const uploaded = await sendImage<UploadedMenuPhoto>(storePath(store.id, "/media/menu-photos"), source.file, {
				x: String(source.focal.x),
				y: String(source.focal.y),
			});
			patch({
				input: { uploadPath: uploaded.uploadPath },
				url: uploaded.previewUrl,
				error: null,
				warnings: uploaded.warnings,
			});
		} catch (cause) {
			patch({ error: failureText(cause, failure) });
		}
	};
	const resend = (key: string, source: PhotoSource) => {
		const next = { ...source };
		onChange((all) =>
			all.map((photo) => (photo.key === key ? { ...photo, source: next, input: null, url: null, error: null } : photo)),
		);
		void send(key, next);
	};
	const add = async (files: Iterable<File>) => {
		const picked = pickImages(files, MAX_MENU_PHOTOS - photos.length);
		setDropped(picked.dropped);
		const added = picked.images.map(chosenPhoto);
		for (const { source } of added) if (source) urls.current.add(source.url);
		onChange((all) => [...all, ...added]);
		const queue = [...added];
		const work = async () => {
			for (let photo = queue.shift(); photo; photo = queue.shift())
				if (photo.source) await send(photo.key, photo.source);
		};
		await Promise.all(Array.from({ length: PARALLEL }, work));
	};
	const move = (from: number, to: number) => {
		if (from !== to && from >= 0 && to >= 0 && to < photos.length) onChange((all) => arrayMove([...all], from, to));
	};
	const at = (key: unknown) => photos.findIndex((photo) => photo.key === key);
	const cropping = photos.find((photo) => photo.key === croppingKey)?.source;
	return (
		<div
			role="group"
			aria-label={t("photo")}
			aria-describedby={error ? errorId : undefined}
			tabIndex={-1}
			data-invalid={Boolean(error)}
			className="flex flex-col gap-2 rounded-m">
			<div>
				<span className="text-body font-semibold">{t("photo")}</span>
				<p className="text-note text-ink-3">{t("photoHint", { max: MAX_MENU_PHOTOS })}</p>
			</div>
			<input
				ref={input}
				type="file"
				accept="image/*"
				multiple
				aria-label={t("photoAdd")}
				className="hidden"
				onChange={(event) => {
					void add(event.target.files ?? []);
					// 同じ写真をもう一度選んでも動くように
					event.target.value = "";
				}}
			/>
			<DndContext
				sensors={sensors}
				collisionDetection={closestCenter}
				onDragEnd={({ active, over }) => over && move(at(active.id), at(over.id))}>
				<SortableContext items={photos.map((photo) => photo.key)} strategy={rectSortingStrategy}>
					<ul className="grid grid-cols-3 gap-3 sm:grid-cols-4">
						{photos.map((photo, index) => (
							<Tile
								key={photo.key}
								photo={photo}
								index={index}
								count={photos.length}
								onMove={(to) => move(index, to)}
								onCrop={() => setCroppingKey(photo.key)}
								onResend={() => photo.source && resend(photo.key, photo.source)}
								onRemove={() => onChange((all) => all.filter((row) => row.key !== photo.key))}
							/>
						))}
						{photos.length < MAX_MENU_PHOTOS && (
							<li>
								<button
									type="button"
									onClick={() => input.current?.click()}
									className="flex aspect-9/16 w-full flex-col items-center justify-center gap-1.5 rounded-m border border-dashed border-line-input bg-surface-2 px-2 text-note font-semibold text-ink-2">
									<ImagePlus aria-hidden className="size-6" />
									{t("photoAdd")}
								</button>
							</li>
						)}
					</ul>
				</SortableContext>
			</DndContext>
			{dropped > 0 && (
				<p role="alert" className="text-note font-semibold text-danger">
					{photoText("dropped", { n: dropped, max: MAX_MENU_PHOTOS })}
				</p>
			)}
			{photos.some((photo) => photo.warnings.length > 0) && (
				<ul className="text-note text-warn">
					{photos.map(
						({ key, warnings }, index) =>
							warnings.length > 0 && (
								<li key={key}>
									{t("photoN", { n: index + 1 })}: {warnings.map((warning) => photoText(`warn_${warning}`)).join("、")}
								</li>
							),
					)}
				</ul>
			)}
			{error && (
				<p id={errorId} role="alert" className="text-note font-semibold text-danger">
					{error}
				</p>
			)}
			<p className="text-note text-ink-3">{t("photoUse")}</p>
			{croppingKey && cropping && (
				<CropDialog
					source={cropping}
					onClose={() => setCroppingKey(null)}
					onDone={(focal) => {
						setCroppingKey(null);
						if (focal.x !== cropping.focal.x || focal.y !== cropping.focal.y)
							resend(croppingKey, { ...cropping, focal });
					}}
				/>
			)}
		</div>
	);
}

/** 写真の角に置くボタン。押せる範囲は 44px のまま、見た目だけを小さくする */
const CORNER = "absolute top-0 [&>svg]:rounded-full [&>svg]:bg-surface [&>svg]:p-1 [&>svg]:shadow-e2";

/**
 * 写真 1 枚。
 *
 * 【設計】幅 360px の画面では、3 列に並べた 1 枚の幅が約 100px になる。44px のボタンは 1 行に 2 つまでしか
 * 並ばないため、並べ替えだけを写真の下に置き、表示範囲の変更と削除は写真の角に置く。
 */
function Tile({
	photo,
	index,
	count,
	onMove,
	onCrop,
	onResend,
	onRemove,
}: {
	photo: DraftPhoto;
	index: number;
	count: number;
	onMove: (to: number) => void;
	onCrop: () => void;
	onResend: () => void;
	onRemove: () => void;
}) {
	const t = useT(menuMessages);
	const n = index + 1;
	const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: photo.key });
	const { source } = photo;
	const isSending = !photo.input && !photo.error;
	const src = photo.url ?? source?.url;
	/** この端末では表示できない画像（HEIC など）。ブラウザの «壊れた画像» のアイコンを見せない */
	const [brokenSrc, setBrokenSrc] = useState<string>();
	return (
		<li
			ref={setNodeRef}
			style={{
				transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
				transition,
			}}
			className={cx("relative flex min-w-0 flex-col", isDragging && "z-1")}>
			<button
				type="button"
				{...attributes}
				{...listeners}
				aria-label={t("photoN", { n })}
				className={cx(
					"relative cursor-grab touch-manipulation overflow-hidden rounded-m bg-surface-2",
					isDragging && "shadow-e2",
				)}>
				<img
					src={src}
					alt=""
					draggable={false}
					onError={() => setBrokenSrc(src)}
					style={!photo.url && source ? { objectPosition: `${source.focal.x}% ${source.focal.y}%` } : undefined}
					className={cx(
						"aspect-9/16 w-full object-cover",
						!photo.input && "opacity-50",
						src && src === brokenSrc && "invisible",
					)}
				/>
				{/* 画質の注意に書く «2 枚目» を、画面で数えずに見つけられるように */}
				<span
					aria-hidden
					className="absolute bottom-1.5 left-1.5 min-w-6 rounded-full bg-surface px-1.5 text-center text-note font-semibold tabular-nums shadow-e2">
					{n}
				</span>
			</button>
			<IconButton label={t("photoRemove", { n })} onClick={onRemove} className={cx(CORNER, "right-0")}>
				<X aria-hidden className="size-7" />
			</IconButton>
			{source && !photo.error && (
				<IconButton label={t("photoCrop", { n })} onClick={onCrop} className={cx(CORNER, "left-0")}>
					<Crop aria-hidden className="size-7" />
				</IconButton>
			)}
			{isSending && (
				<p role="status" className="text-center text-note text-ink-3">
					{t("photoSendingNow")}
				</p>
			)}
			{photo.error && (
				<>
					<p className="text-note font-semibold text-danger">{photo.error}</p>
					<Button className="!px-1.5 !text-note" onClick={onResend}>
						{t("photoResend")}
					</Button>
				</>
			)}
			<div className="flex items-center justify-between">
				<IconButton label={t("photoBefore", { n })} disabled={index === 0} onClick={() => onMove(index - 1)}>
					<ChevronLeft aria-hidden className="size-5" />
				</IconButton>
				<IconButton label={t("photoAfter", { n })} disabled={index === count - 1} onClick={() => onMove(index + 1)}>
					<ChevronRight aria-hidden className="size-5" />
				</IconButton>
			</div>
		</li>
	);
}
