import { CHOOSABLE_PHOTO_KINDS, type PhotoKind, type StorePhoto } from "@shared/contracts/storeMedia";
import { useState, type DragEvent } from "react";
import { FocalPicker } from "../../../features/photos/FocalPicker";
import { photoMessages } from "../../../features/photos/messages";
import { PhotoSheet } from "../../../features/photos/PhotoSheet";
import { ReorderPhotos } from "../../../features/photos/ReorderPhotos";
import { StorePicture } from "../../../features/photos/StorePicture";
import { UploadSheet } from "../../../features/photos/UploadSheet";
import { usePhotos } from "../../../features/photos/usePhotos";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import {
	Badge,
	Button,
	ChipGroup,
	Dialog,
	EmptyState,
	ErrorState,
	LinkButton,
	Notice,
	Page,
	SkeletonRows,
} from "../../../ui";

type Shown = PhotoKind | "all";

export default function PhotosScreen() {
	const t = useT(photoMessages);
	const { store } = useStore();
	const photos = usePhotos();
	const [shown, setShown] = useState<Shown>("all");
	const [editingId, setEditingId] = useState<string | null>(null);
	const [adding, setAdding] = useState<readonly File[] | null>(null);
	const [isOrdering, setIsOrdering] = useState(false);
	const [isDropping, setIsDropping] = useState(false);
	const list = photos.data;
	const cover = list?.photos.find((photo) => photo.kind === "cover") ?? null;
	const all = list?.photos.filter((photo) => photo.kind !== "cover") ?? [];
	const visible = shown === "all" ? all : all.filter((photo) => photo.kind === shown);
	const editing = all.find((photo) => photo.id === editingId);
	const canAdd = list?.isLinked === true && !isOrdering;
	const isCover = (photo: StorePhoto) => cover !== null && cover.image.thumbUrl === photo.image.thumbUrl;

	const onDrag = (event: DragEvent) => {
		if (!canAdd || adding !== null || !event.dataTransfer.types.includes("Files")) return;
		event.preventDefault();
		setIsDropping(event.type !== "drop");
		if (event.type === "drop") setAdding([...event.dataTransfer.files]);
	};
	const verify = <LinkButton to={`/app/${store.id}/verify`}>{t("toVerify")}</LinkButton>;
	return (
		<Page
			title={t("title")}
			lead={t("lead")}
			actions={
				canAdd &&
				all.length > 0 && (
					<Button variant="primary" onClick={() => setAdding([])}>
						{t("add")}
					</Button>
				)
			}>
			{photos.error && !list ? (
				<ErrorState error={photos.error} onRetry={() => void photos.refetch()} />
			) : !list ? (
				<SkeletonRows />
			) : !list.isLinked ? (
				<EmptyState title={t("notLinkedTitle")} body={t("notLinkedBody")} action={verify} />
			) : (
				<div
					onDragOver={onDrag}
					onDrop={onDrag}
					onDragLeave={(event) =>
						!event.currentTarget.contains(event.relatedTarget as Node | null) && setIsDropping(false)
					}
					className={cx(
						"flex min-h-[50dvh] flex-col gap-6 rounded-m",
						isDropping && "outline-3 outline-offset-8 outline-cta outline-dashed",
					)}>
					{isDropping && <p className="sr-only">{t("dropHere")}</p>}
					{!list.canPublish && (
						<Notice tone="warn" action={verify}>
							{t("notPublicYet")}
						</Notice>
					)}
					<Notice title={t("foodTitle")} action={<LinkButton to={`/app/${store.id}/menus`}>{t("toMenus")}</LinkButton>}>
						{t("foodBody")}
					</Notice>
					{all.length === 0 ? (
						<EmptyState
							title={t("emptyTitle")}
							body={t("emptyBody")}
							action={
								<Button variant="primary" onClick={() => setAdding([])}>
									{t("add")}
								</Button>
							}
						/>
					) : isOrdering ? (
						<ReorderPhotos photos={all} onReorder={photos.reorder} onDone={() => setIsOrdering(false)} />
					) : (
						<>
							<Cover cover={cover} first={all.find((photo) => photo.isPublished) ?? null} photos={photos} />
							<div className="flex flex-wrap items-center justify-between gap-3">
								<ChipGroup
									label={t("kindLabel")}
									options={(["all", ...CHOOSABLE_PHOTO_KINDS] as const).map((value) => ({
										value: value as Shown,
										label:
											value === "all"
												? `${t("all")} ${all.length}`
												: `${t(`kind_${value}`)} ${all.filter((photo) => photo.kind === value).length}`,
									}))}
									value={shown}
									onChange={setShown}
								/>
								{all.length > 1 && (
									<Button variant="quiet" onClick={() => setIsOrdering(true)}>
										{t("reorder")}
									</Button>
								)}
							</div>
							{visible.length === 0 ? (
								<EmptyState title={t("emptyKind")} action={<Button onClick={() => setAdding([])}>{t("add")}</Button>} />
							) : (
								<ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
									{visible.map((photo, index) => (
										<li key={photo.id} className="flex min-w-0 flex-col gap-1">
											<button
												type="button"
												aria-label={t("openPhoto", { kind: t(`kind_${photo.kind}`), n: index + 1 })}
												onClick={() => setEditingId(photo.id)}
												className="overflow-hidden rounded-m">
												<StorePicture
													image={photo.image}
													size="medium"
													className={cx("aspect-4/3 w-full", !photo.isPublished && "opacity-50")}
												/>
											</button>
											<span className="flex flex-wrap items-center gap-1.5 text-note text-ink-3">
												{shown === "all" && <span>{t(`kind_${photo.kind}`)}</span>}
												{isCover(photo) && <Badge>{t("kind_cover")}</Badge>}
												{!photo.isPublished && <Badge>{t("hidden")}</Badge>}
											</span>
											{photo.caption && <span className="truncate text-note">{photo.caption}</span>}
										</li>
									))}
								</ul>
							)}
						</>
					)}
				</div>
			)}
			{editing && (
				<PhotoSheet
					key={editing.id}
					photo={editing}
					isCover={isCover(editing)}
					photos={photos}
					onClose={() => setEditingId(null)}
				/>
			)}
			{adding && (
				<UploadSheet
					initialFiles={adding}
					initialKind={shown === "all" ? null : shown}
					onAdded={() => void photos.refresh()}
					onClose={() => setAdding(null)}
				/>
			)}
		</Page>
	);
}

/** いちばん上の 1 枚。店のページと一覧に出る形のまま見せる */
function Cover({
	cover,
	first,
	photos,
}: {
	cover: StorePhoto | null;
	/** まだ選んでいないとき、客のページで代わりに出る 1 枚 */
	first: StorePhoto | null;
	photos: ReturnType<typeof usePhotos>;
}) {
	const t = useT(photoMessages);
	const [focal, setFocal] = useState<StorePhoto["image"]["focal"] | null>(null);
	const shown = cover ?? first;
	if (!shown) return null;
	const save = async () => {
		if (focal && (await photos.send("PATCH", `/photos/${shown.id}`, { focal })).ok) setFocal(null);
	};
	return (
		<section aria-label={t("cover")} className="flex flex-wrap items-center gap-x-6 gap-y-3">
			<StorePicture image={shown.image} size="full" className="aspect-video w-full max-w-[448px] rounded-m" />
			<div className="flex max-w-[384px] flex-col items-start gap-1">
				<h2 className="text-section font-bold">{t("cover")}</h2>
				<p className="text-body text-ink-3">{t(cover ? "coverBody" : "coverAuto")}</p>
				<div className="-ml-3 flex flex-wrap">
					<Button variant="quiet" onClick={() => setFocal(shown.image.focal)}>
						{t("changeFocal")}
					</Button>
					{cover && (
						<Button
							variant="quiet"
							isBusy={photos.isBusy}
							onClick={() => void photos.send("DELETE", `/photos/${cover.id}`)}>
							{t("removeCover")}
						</Button>
					)}
				</div>
			</div>
			<Dialog
				isOpen={focal !== null}
				onClose={() => setFocal(null)}
				title={t("focalTitle")}
				footer={
					<Button variant="primary" isBusy={photos.isBusy} onClick={() => void save()}>
						{t("focalDone")}
					</Button>
				}>
				{focal && <FocalPicker image={shown.image} focal={focal} onChange={setFocal} />}
			</Dialog>
		</section>
	);
}
