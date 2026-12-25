import {
	CHOOSABLE_PHOTO_KINDS,
	MAX_PHOTOS,
	type CreatedPhoto,
	type ImageWarning,
	type PhotoKind,
} from "@shared/contracts/storeMedia";
import { Check, ImagePlus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { storePath } from "../../lib/api";
import { focusFirstInvalid } from "../../lib/focusInvalid";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, Checkbox, ChipGroup, FormStack, IconButton, Notice, Select, Sheet, showToast } from "../../ui";
import { failureText } from "./failure";
import { failureMessages, photoMessages } from "./messages";
import { pickImages } from "./pick";
import { sendImage } from "./upload";

type Picked = {
	id: string;
	file: File;
	url: string;
	/** null なら、上で選んだ種類に合わせる */
	kind: PhotoKind | null;
	state: "waiting" | "sending" | "sent" | "failed";
	error?: string;
	warnings: readonly ImageWarning[];
};
/** 細い回線で全部を同時に送ると、どれも終わらないまま時間切れになる */
const PARALLEL = 2;

const toPicked = (file: File): Picked => ({
	id: crypto.randomUUID(),
	file,
	url: URL.createObjectURL(file),
	kind: null,
	state: "waiting",
	warnings: [],
});

/** 写真をまとめて足す。1 枚ずつ送るので、途中で切れても届いた分は残り、残りだけ送り直せる */
export function UploadSheet({
	initialFiles,
	initialKind,
	onAdded,
	onClose,
}: {
	initialFiles: readonly File[];
	initialKind: PhotoKind | null;
	onAdded: () => void;
	onClose: () => void;
}) {
	const t = useT(photoMessages);
	const failure = useT(failureMessages);
	const { store } = useStore();
	const input = useRef<HTMLInputElement>(null);
	const [first] = useState(() => pickImages(initialFiles, MAX_PHOTOS));
	const [picked, setPicked] = useState<Picked[]>(() => first.images.map(toPicked));
	/** 直前に選択したうち、追加できなかった数 */
	const [dropped, setDropped] = useState(first.dropped);
	const [kind, setKind] = useState<PhotoKind>(initialKind && initialKind !== "cover" ? initialKind : "interior");
	const [isAllowed, setIsAllowed] = useState(false);
	const [hasTried, setHasTried] = useState(false);
	const [isSending, setIsSending] = useState(false);
	const urls = useRef(new Set<string>());
	for (const photo of picked) urls.current.add(photo.url);
	useEffect(() => {
		const made = urls.current;
		return () => made.forEach((url) => URL.revokeObjectURL(url));
	}, []);

	const patch = (id: string, part: Partial<Picked>) =>
		setPicked((all) => all.map((photo) => (photo.id === id ? { ...photo, ...part } : photo)));
	const rest = picked.filter((photo) => photo.state !== "sent");
	const doneCount = picked.length - rest.length;
	const failedCount = picked.filter((photo) => photo.state === "failed").length;
	const warned = picked.filter((photo) => photo.warnings.length > 0);

	const send = async () => {
		setHasTried(true);
		if (!isAllowed) return focusFirstInvalid("[role=dialog]");
		setIsSending(true);
		const queue = [...rest];
		let failed = 0;
		const warnings: ImageWarning[] = [];
		const work = async () => {
			for (let photo = queue.shift(); photo; photo = queue.shift()) {
				patch(photo.id, { state: "sending", error: undefined });
				try {
					// id は端末で決める。届いたのに返事だけ落ちたとき、送り直しても 2 枚にならない
					const created = await sendImage<CreatedPhoto>(storePath(store.id, "/photos"), photo.file, {
						id: photo.id,
						kind: photo.kind ?? kind,
					});
					warnings.push(...created.warnings);
					patch(photo.id, { state: "sent", warnings: created.warnings });
				} catch (error) {
					failed += 1;
					patch(photo.id, { state: "failed", error: failureText(error, failure) });
				}
			}
		};
		await Promise.all(Array.from({ length: PARALLEL }, work));
		setIsSending(false);
		onAdded();
		if (failed > 0) return;
		showToast({ message: t("uploadDone", { n: picked.length }) });
		// 粗い・ぼけている写真があったときだけ、読んでから閉じてもらう
		if (warnings.length === 0) onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={() => !isSending && onClose()}
			title={t("uploadTitle")}
			footer={
				rest.length > 0 ? (
					<Button variant="primary" isBusy={isSending} onClick={() => void send()}>
						{failedCount > 0 ? t("resend") : t("addN", { n: rest.length })}
					</Button>
				) : (
					picked.length > 0 && <Button onClick={onClose}>{t("close")}</Button>
				)
			}>
			<FormStack>
				<input
					ref={input}
					type="file"
					accept="image/*"
					multiple
					aria-label={t("choose")}
					className="hidden"
					onChange={(event) => {
						const added = pickImages(event.target.files ?? [], MAX_PHOTOS - picked.length);
						setDropped(added.dropped);
						setPicked((all) => [...all, ...added.images.map(toPicked)]);
						event.target.value = "";
					}}
				/>
				{!isSending && (
					<Button
						icon={<ImagePlus aria-hidden className="size-5" />}
						className="w-fit"
						onClick={() => input.current?.click()}>
						{t("choose")}
					</Button>
				)}
				{!isSending && dropped > 0 && <Notice tone="danger">{t("dropped", { n: dropped, max: MAX_PHOTOS })}</Notice>}
				{isSending && (
					<div className="flex flex-col gap-1.5">
						<p role="status" className="text-body font-semibold">
							{t("uploading", { done: doneCount, total: picked.length })}
						</p>
						<progress value={doneCount} max={picked.length} className="h-2 w-full accent-cta" />
						<p className="text-note text-ink-3">{t("uploadKeepOpen")}</p>
					</div>
				)}
				{!isSending && failedCount > 0 && <Notice tone="danger">{t("uploadFailed", { n: failedCount })}</Notice>}
				{!isSending && warned.length > 0 && (
					<Notice tone="warn" title={t("warnTitle")}>
						{t("warnBody")}
					</Notice>
				)}
				{picked.length > 0 && (
					<ul className="divide-y divide-line border-y border-line">
						{picked.map((photo) => (
							<li key={photo.id} className="flex items-center gap-3 py-2">
								<img src={photo.url} alt="" className="size-16 shrink-0 rounded-s bg-surface-2 object-cover" />
								<div className="flex min-w-0 flex-1 flex-col gap-1">
									{photo.state === "waiting" && !isSending ? (
										<Select
											aria-label={t("kindLabel")}
											options={CHOOSABLE_PHOTO_KINDS.map((value) => ({ value, label: t(`kind_${value}`) }))}
											value={(photo.kind ?? kind) as (typeof CHOOSABLE_PHOTO_KINDS)[number]}
											onChange={(value) => patch(photo.id, { kind: value })}
										/>
									) : (
										<span className="flex items-center gap-1 text-body">
											{photo.state === "sent" && <Check aria-hidden className="size-4 text-ok" />}
											{photo.state !== "failed" && t(photo.state)}
										</span>
									)}
									{photo.error && <span className="text-note font-semibold text-danger">{photo.error}</span>}
									{photo.warnings.length > 0 && (
										<span className="text-note text-warn">
											{photo.warnings.map((warning) => t(`warn_${warning}`)).join("、")}
										</span>
									)}
								</div>
								{!isSending && photo.state !== "sent" && (
									<IconButton
										label={t("removeFromList")}
										onClick={() => setPicked((all) => all.filter((row) => row.id !== photo.id))}>
										<X aria-hidden className="size-5" />
									</IconButton>
								)}
							</li>
						))}
					</ul>
				)}
				{rest.length > 0 && !isSending && (
					<>
						<div className="flex flex-col gap-1.5">
							<span className="text-body font-semibold">{t("kindLabel")}</span>
							<ChipGroup
								label={t("kindLabel")}
								options={CHOOSABLE_PHOTO_KINDS.map((value) => ({ value, label: t(`kind_${value}`) }))}
								value={kind as (typeof CHOOSABLE_PHOTO_KINDS)[number]}
								onChange={(value) => {
									setKind(value);
									setPicked((all) => all.map((photo) => ({ ...photo, kind: null })));
								}}
							/>
						</div>
						<div tabIndex={-1} data-invalid={hasTried && !isAllowed} className="outline-none">
							<Checkbox
								label={t("consent")}
								description={t("consentBody")}
								checked={isAllowed}
								onChange={setIsAllowed}
							/>
							{hasTried && !isAllowed && (
								<p role="alert" className="text-note font-semibold text-danger">
									{t("consentNeeded")}
								</p>
							)}
						</div>
					</>
				)}
			</FormStack>
		</Sheet>
	);
}
