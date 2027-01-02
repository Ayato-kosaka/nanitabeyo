import { MAX_MENU_MEDIA, MENU_VIDEO } from "@shared/domain/menu";
import { closestCenter, DndContext } from "@dnd-kit/core";
import { arrayMove, rectSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { AlertTriangle, MoreHorizontal, Play, Upload } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { Button, IconButton, Menu, type MenuItem as Operation } from "../../ui";
import { photoMessages } from "../photos/messages";
import { useSortSensors } from "../photos/ReorderPhotos";
import { CropDialog } from "./CropDialog";
import { isSending, type DraftMedia } from "./itemDraft";
import { menuMessages } from "./messages";
import { Panel } from "./Panel";
import { useMediaUpload } from "./useMediaUpload";
import { durationText } from "./video";

const ACCEPT = ["image/*", ...MENU_VIDEO.contentTypes, ".mov", ".mp4"].join(",");

/** 写真・動画の欄。表示する順に並べ、先頭が一覧の表紙になる */
export function MediaField({
	media,
	error,
	onChange,
	sns,
	snsButton,
}: {
	media: readonly DraftMedia[];
	error: string | null;
	onChange: (update: (media: readonly DraftMedia[]) => readonly DraftMedia[]) => void;
	/** 保存時に追加する SNS の投稿 */
	sns?: ReactNode;
	snsButton: ReactNode;
}) {
	const t = useT(menuMessages);
	const photoText = useT(photoMessages);
	const errorId = useId();
	const input = useRef<HTMLInputElement>(null);
	const sensors = useSortSensors();
	const upload = useMediaUpload(media, onChange);
	const [croppingKey, setCroppingKey] = useState<string | null>(null);
	/** 中の要素へ移動するたびに dragleave が発生するため、深さで判定する */
	const [dragDepth, setDragDepth] = useState(0);
	const move = (from: number, to: number) => {
		if (from !== to && from >= 0 && to >= 0 && to < media.length) onChange((all) => arrayMove([...all], from, to));
	};
	const at = (key: unknown) => media.findIndex((one) => one.key === key);
	const cropping = media.find((one) => one.key === croppingKey)?.source;
	const isFull = media.length >= MAX_MENU_MEDIA;
	const video = media.find((one) => one.video)?.video;
	const isOver = dragDepth > 0;
	return (
		<Panel title={t("media")} description={t("mediaCount", { n: media.length, max: MAX_MENU_MEDIA })}>
			<div
				role="group"
				aria-label={t("media")}
				aria-describedby={error ? errorId : undefined}
				tabIndex={-1}
				data-invalid={Boolean(error)}
				className="flex flex-col gap-3 rounded-m outline-none"
				onDragEnter={(event) => {
					if (event.dataTransfer.types.includes("Files")) setDragDepth((depth) => depth + 1);
				}}
				onDragLeave={() => setDragDepth((depth) => Math.max(0, depth - 1))}
				onDragOver={(event) => event.dataTransfer.types.includes("Files") && event.preventDefault()}
				onDrop={(event) => {
					if (!event.dataTransfer.types.includes("Files")) return;
					event.preventDefault();
					setDragDepth(0);
					void upload.add(event.dataTransfer.files);
				}}>
				<input
					ref={input}
					type="file"
					accept={ACCEPT}
					multiple
					aria-label={t("mediaPick")}
					className="hidden"
					onChange={(event) => {
						void upload.add([...(event.target.files ?? [])]);
						// 同じファイルを再度選択しても動作するように
						event.target.value = "";
					}}
				/>
				<div className="@container">
					<div className="flex flex-col gap-3 @min-[560px]:flex-row @min-[560px]:flex-wrap">
						<DndContext
							sensors={sensors}
							collisionDetection={closestCenter}
							onDragEnd={({ active, over }) => over && move(at(active.id), at(over.id))}>
							<SortableContext items={media.map((one) => one.key)} strategy={rectSortingStrategy}>
								{media.length > 0 && (
									<ul className="grid grid-cols-3 gap-3 @min-[560px]:contents">
										{media.map((one, index) => (
											<Tile
												key={one.key}
												media={one}
												index={index}
												count={media.length}
												onMove={(to) => move(index, to)}
												onCrop={() => setCroppingKey(one.key)}
												onResend={() => upload.resend(one.key)}
												onRemove={() => upload.remove(one.key)}
											/>
										))}
									</ul>
								)}
							</SortableContext>
						</DndContext>
						<div
							className={cx(
								"flex flex-1 flex-col items-center justify-center gap-2.5 rounded-m border-dashed border-line-input text-center @min-[560px]:min-h-[132px] @min-[560px]:min-w-[220px] @min-[560px]:border @min-[560px]:px-3 @min-[560px]:py-4",
								// 狭い幅では、登録済みの写真の下に追加のボタンだけを置く
								media.length === 0
									? "min-h-[132px] border px-3 py-4 @min-[560px]:min-h-[208px]"
									: "@max-[560px]:items-stretch @max-[560px]:[&_button]:flex-1 @max-[560px]:[&>svg]:hidden",
								isOver ? "bg-surface-3" : media.length === 0 ? "bg-surface-2" : "@min-[560px]:bg-surface-2",
							)}>
							{isFull ? (
								<p className="text-note text-ink-3">{t("mediaFull", { max: MAX_MENU_MEDIA })}</p>
							) : (
								<>
									<Upload aria-hidden className="size-6 text-ink-3 pointer-coarse:hidden" />
									<p className="text-body font-semibold pointer-coarse:hidden">{t("mediaDrop")}</p>
									<div className="flex flex-wrap justify-center gap-2">
										<Button onClick={() => input.current?.click()}>{t("mediaPick")}</Button>
										{snsButton}
									</div>
								</>
							)}
							{isFull && snsButton}
						</div>
					</div>
				</div>
				{error && (
					<p id={errorId} role="alert" className="text-note font-semibold text-danger">
						{error}
					</p>
				)}
				{upload.dropped && (
					<p role="alert" className="text-note font-semibold text-danger">
						{t("mediaDropped", { n: upload.dropped.count })}
						{t(`dropped_${upload.dropped.reason}`, { max: MAX_MENU_MEDIA })}
					</p>
				)}
				{media.some((one) => one.error) && (
					<ul className="flex flex-col gap-1 text-note text-danger">
						{media.map(
							(one, index) =>
								one.error && (
									<li key={one.key}>
										{t(one.video ? "videoN" : "photoN", { n: index + 1 })}: {one.error}
									</li>
								),
						)}
					</ul>
				)}
				{media.some((one) => one.warnings.length > 0) && (
					<ul className="text-note text-warn">
						{media.map(
							({ key, warnings }, index) =>
								warnings.length > 0 && (
									<li key={key}>
										{t("photoN", { n: index + 1 })}:{" "}
										{warnings.map((warning) => photoText(`warn_${warning}`)).join("、")}
									</li>
								),
						)}
					</ul>
				)}
				{video?.source && !video.problem && <p className="text-note text-ink-2">{t("videoAfterSave")}</p>}
				{video?.status === "processing" && (
					<p role="status" className="text-note text-ink-2">
						{t("videoConverting")}
					</p>
				)}
				{video?.status === "failed" && (
					<p role="alert" className="text-note font-semibold text-danger">
						{t("videoFailedHint")}
					</p>
				)}
				{sns}
				<p className="text-note text-ink-3 md:[&>span]:inline-block">
					{/* 折り返す場合は、文の区切りで折り返す */}
					<span>{t("mediaHint")}</span>
					<span>{t("mediaVideo")}</span>
					<br />
					{t("mediaUse")}
				</p>
			</div>
			{croppingKey && cropping && (
				<CropDialog
					source={cropping}
					onClose={() => setCroppingKey(null)}
					onDone={(focal) => {
						setCroppingKey(null);
						if (focal.x !== cropping.focal.x || focal.y !== cropping.focal.y) upload.resend(croppingKey, focal);
					}}
				/>
			)}
		</Panel>
	);
}

/** 写真・動画 1 点。並べ替えはドラッグと操作の一覧の両方で行える */
function Tile({
	media,
	index,
	count,
	onMove,
	onCrop,
	onResend,
	onRemove,
}: {
	media: DraftMedia;
	index: number;
	count: number;
	onMove: (to: number) => void;
	onCrop: () => void;
	onResend: () => void;
	onRemove: () => void;
}) {
	const t = useT(menuMessages);
	const n = index + 1;
	const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: media.key });
	const { source, video } = media;
	const src = media.url ?? source?.url;
	/** この端末では表示できない画像（HEIC など）。ブラウザの «壊れた画像» のアイコンを表示しない */
	const [brokenSrc, setBrokenSrc] = useState<string>();
	const isBusy = isSending(media);
	const canResend = media.error !== null && !video?.problem;
	const isFailed = media.error !== null || video?.status === "failed";
	const operations: { items: Operation[] }[] = [
		{
			items: [
				...(index > 0
					? [
							{ key: "first", label: t("mediaFirst"), onSelect: () => onMove(0) },
							{ key: "before", label: t("mediaBefore"), onSelect: () => onMove(index - 1) },
						]
					: []),
				...(index < count - 1 ? [{ key: "after", label: t("mediaAfter"), onSelect: () => onMove(index + 1) }] : []),
				...(source && !media.error ? [{ key: "crop", label: t("mediaCrop"), onSelect: onCrop }] : []),
				...(canResend ? [{ key: "resend", label: t("mediaResend"), onSelect: onResend }] : []),
			],
		},
		{ items: [{ key: "remove", label: t(video ? "videoRemove" : "mediaRemove"), isDanger: true, onSelect: onRemove }] },
	].filter(({ items }) => items.length > 0);
	const status = isBusy
		? video
			? video.durationMs === null
				? t("mediaPreparing")
				: t("mediaUploading")
			: t("mediaUploading")
		: isFailed
			? null
			: video?.status === "processing"
				? t("videoProcessing")
				: video?.source
					? t("videoReady")
					: null;
	return (
		<li
			ref={setNodeRef}
			style={{
				transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
				transition,
			}}
			className={cx("relative min-w-0 @min-[560px]:w-[117px]", isDragging && "z-1")}>
			<button
				type="button"
				{...attributes}
				{...listeners}
				aria-label={t(video ? "videoN" : "photoN", { n })}
				className={cx(
					"relative block w-full cursor-grab touch-manipulation overflow-hidden rounded-m bg-surface-3",
					isDragging && "shadow-e2",
				)}>
				{src ? (
					<img
						src={src}
						alt=""
						data-media="dish"
						draggable={false}
						onError={() => setBrokenSrc(src)}
						style={!media.url && source ? { objectPosition: `${source.focal.x}% ${source.focal.y}%` } : undefined}
						className={cx(
							"aspect-9/16 w-full object-cover",
							(isBusy || isFailed) && "opacity-50",
							src === brokenSrc && "invisible",
						)}
					/>
				) : (
					<span className="flex aspect-9/16 w-full items-center justify-center text-ink-3">
						<Play aria-hidden className="size-6" />
					</span>
				)}
				<span className="absolute top-1.5 left-1.5 flex flex-col items-start gap-1">
					<span className="min-w-6 rounded-full bg-surface px-2 text-center text-sub font-semibold tabular-nums shadow-e1">
						{index === 0 ? t("cover") : n}
					</span>
					{video && (
						<span className="inline-flex items-center gap-1 rounded-full bg-surface px-2 text-sub font-semibold tabular-nums shadow-e1">
							<Play aria-hidden className="size-2.5 fill-current" />
							{video.durationMs === null ? t("videoMark") : durationText(video.durationMs)}
						</span>
					)}
				</span>
				{isFailed && (
					<span className="absolute inset-0 flex items-center justify-center text-danger">
						<AlertTriangle aria-hidden className="size-7" />
					</span>
				)}
				{status && (
					<span
						role="status"
						className="absolute inset-x-1.5 bottom-1.5 flex flex-col gap-1 rounded-s bg-surface px-2 py-1 text-left text-sub font-semibold shadow-e1">
						<span className="flex justify-between gap-1">
							{status}
							{isBusy && video && video.progress > 0 && <span className="tabular-nums">{video.progress}%</span>}
						</span>
						{isBusy && video && (
							<span className="h-1 overflow-hidden rounded-full bg-surface-3">
								<span className="block h-full rounded-full bg-ink-2" style={{ width: `${video.progress}%` }} />
							</span>
						)}
					</span>
				)}
			</button>
			<Menu
				label={t("mediaMenu", { n })}
				align="end"
				groups={operations}
				trigger={
					<IconButton
						label={t("mediaMenu", { n })}
						className="absolute top-0 right-0 [&>svg]:rounded-full [&>svg]:bg-surface [&>svg]:p-1 [&>svg]:shadow-e2">
						<MoreHorizontal aria-hidden className="size-6" />
					</IconButton>
				}
			/>
			{canResend && (
				<Button className="mt-1.5 w-full !px-1 !text-note" onClick={onResend}>
					{t("mediaResend")}
				</Button>
			)}
		</li>
	);
}
