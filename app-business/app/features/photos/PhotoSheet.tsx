import { CHOOSABLE_PHOTO_KINDS, type StorePhoto, type UpdatePhotoInput } from "@shared/contracts/storeMedia";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, ConfirmDialog, Field, FormStack, Input, Select, Sheet, showToast, Switch } from "../../ui";
import { FocalPicker } from "./FocalPicker";
import { photoMessages } from "./messages";
import type { usePhotos } from "./usePhotos";

/** 写真 1 枚を直す。見せたい所・種類・説明・見せるか・いちばん上にするか */
export function PhotoSheet({
	photo,
	isCover,
	photos,
	onClose,
}: {
	photo: StorePhoto;
	/** この写真が、いちばん上の 1 枚にも使われている */
	isCover: boolean;
	photos: ReturnType<typeof usePhotos>;
	onClose: () => void;
}) {
	const t = useT(photoMessages);
	const [draft, setDraft] = useState({
		kind: photo.kind as (typeof CHOOSABLE_PHOTO_KINDS)[number],
		caption: photo.caption ?? "",
		isPublished: photo.isPublished,
		focal: photo.image.focal,
	});
	const [isRemoving, setIsRemoving] = useState(false);
	const set = (part: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...part }));
	const save = async () => {
		const { kind, caption, isPublished, focal } = draft;
		const change: UpdatePhotoInput = {
			...(kind !== photo.kind && { kind }),
			...(caption.trim() !== (photo.caption ?? "") && { caption: caption.trim() || null }),
			...(isPublished !== photo.isPublished && { isPublished }),
			...((focal.x !== photo.image.focal.x || focal.y !== photo.image.focal.y) && { focal }),
		};
		if (Object.keys(change).length > 0 && !(await photos.send("PATCH", `/photos/${photo.id}`, change)).ok) return;
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("editTitle")}
			footer={
				<>
					<Button variant="quiet" className="mr-auto !text-danger" onClick={() => setIsRemoving(true)}>
						{t("remove")}
					</Button>
					<Button variant="primary" isBusy={photos.isBusy} onClick={() => void save()}>
						{t("save")}
					</Button>
				</>
			}>
			<FormStack>
				<FocalPicker image={photo.image} focal={draft.focal} onChange={(focal) => set({ focal })} />
				{isCover ? (
					<p className="text-body font-semibold">{t("isCover")}</p>
				) : (
					<Button
						className="w-fit"
						isBusy={photos.isBusy}
						onClick={() =>
							void photos
								.send("PUT", "/photos/cover", { photoId: photo.id, focal: draft.focal })
								.then((result) => result.ok && showToast({ message: t("coverSet") }))
						}>
						{t("useAsCover")}
					</Button>
				)}
				<Field label={t("kindLabel")}>
					<Select
						options={CHOOSABLE_PHOTO_KINDS.map((value) => ({ value, label: t(`kind_${value}`) }))}
						value={draft.kind}
						onChange={(kind) => set({ kind })}
					/>
				</Field>
				<Field label={t("caption")} hint={t("captionHint")}>
					<Input value={draft.caption} maxLength={200} onChange={(event) => set({ caption: event.target.value })} />
				</Field>
				<Switch
					label={t("published")}
					description={t("publishedBody")}
					checked={draft.isPublished}
					onChange={(isPublished) => set({ isPublished })}
				/>
			</FormStack>
			<ConfirmDialog
				isOpen={isRemoving}
				onClose={() => setIsRemoving(false)}
				onConfirm={() =>
					void photos.send("DELETE", `/photos/${photo.id}`).then((result) => {
						setIsRemoving(false);
						if (!result.ok) return;
						showToast({ message: t("removed") });
						onClose();
					})
				}
				title={t("removeTitle")}
				body={t("removeBody")}
				confirmLabel={t("remove")}
				isDanger
				isBusy={photos.isBusy}
			/>
		</Sheet>
	);
}
