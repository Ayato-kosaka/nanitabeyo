import type { UploadedMenuPhoto } from "@shared/contracts/storeMedia";
import { MAX_MENU_PHOTOS } from "@shared/domain/menu";
import { closestCenter, DndContext } from "@dnd-kit/core";
import { arrayMove, rectSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { ChevronLeft, ChevronRight, Crop, ImagePlus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { storePath } from "../../lib/api";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, IconButton } from "../../ui";
import { failureText } from "../photos/failure";
import { failureMessages, photoMessages } from "../photos/messages";
import { useSortSensors } from "../photos/ReorderPhotos";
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
	const failure = useT(failureMessages);
	const { store } = useStore();
	const input = useRef<HTMLInputElement>(null);
	const sensors = useSortSensors();
	const [croppingKey, setCroppingKey] = useState<string | null>(null);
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
		const added = [...files]
			.filter((file) => file.type.startsWith("image/"))
			.slice(0, MAX_MENU_PHOTOS - photos.length)
			.map(chosenPhoto);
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
	const warned = new Set(photos.flatMap((photo) => photo.warnings));
	return (
		<div role="group" aria-label={t("photo")} className="flex flex-col gap-2">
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
			<Warnings warnings={[...warned]} />
			{error && (
				<p role="alert" className="text-note font-semibold text-danger">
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

function Warnings({ warnings }: { warnings: DraftPhoto["warnings"] }) {
	const t = useT(photoMessages);
	if (warnings.length === 0) return null;
	return <p className="text-note text-warn">{warnings.map((warning) => t(`warn_${warning}`)).join("、")}</p>;
}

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
				className={cx("cursor-grab touch-manipulation overflow-hidden rounded-m", isDragging && "shadow-e2")}>
				<img
					src={photo.url ?? source?.url}
					alt=""
					draggable={false}
					style={!photo.url && source ? { objectPosition: `${source.focal.x}% ${source.focal.y}%` } : undefined}
					className={cx("aspect-9/16 w-full bg-surface-2 object-cover", !photo.input && "opacity-50")}
				/>
			</button>
			<IconButton
				label={t("photoRemove", { n })}
				onClick={onRemove}
				className="absolute top-0 right-0 [&>svg]:rounded-full [&>svg]:bg-surface [&>svg]:p-1 [&>svg]:shadow-e2">
				<X aria-hidden className="size-7" />
			</IconButton>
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
				{source && !photo.error ? (
					<IconButton label={t("photoCrop", { n })} onClick={onCrop}>
						<Crop aria-hidden className="size-5" />
					</IconButton>
				) : (
					<span className="text-note text-ink-3 tabular-nums">{n}</span>
				)}
				<IconButton label={t("photoAfter", { n })} disabled={index === count - 1} onClick={() => onMove(index + 1)}>
					<ChevronRight aria-hidden className="size-5" />
				</IconButton>
			</div>
		</li>
	);
}
