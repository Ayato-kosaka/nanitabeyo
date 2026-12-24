import type { ImageWarning } from "@shared/contracts/storeMedia";
import { withFocal, type StoreImage } from "@shared/domain/storeImage";
import { ImagePlus } from "lucide-react";
import { useRef, useState } from "react";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, Dialog } from "../../ui";
import { failureText } from "./failure";
import { FocalPicker } from "./FocalPicker";
import { failureMessages, photoMessages } from "./messages";
import { StorePicture } from "./StorePicture";
import { uploadImage } from "./upload";

/** 品やコースに付ける写真 1 枚。選んだらその場で送り、保存を押すまで品には付かない */
export function ImageField({
	label,
	image,
	onChange,
}: {
	label: string;
	image: StoreImage | null;
	onChange: (image: StoreImage | null) => void;
}) {
	const t = useT(photoMessages);
	const failure = useT(failureMessages);
	const { store } = useStore();
	const input = useRef<HTMLInputElement>(null);
	const [isSending, setIsSending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [warnings, setWarnings] = useState<readonly ImageWarning[]>([]);
	const [isChoosingFocal, setIsChoosingFocal] = useState(false);
	const choose = () => input.current?.click();
	const send = async (file: File | undefined) => {
		if (!file) return;
		setIsSending(true);
		setError(null);
		try {
			const uploaded = await uploadImage(store.id, file);
			setWarnings(uploaded.warnings);
			onChange(uploaded.image);
		} catch (cause) {
			setError(failureText(cause, failure));
		} finally {
			setIsSending(false);
		}
	};
	return (
		<div role="group" aria-label={label} className="flex flex-col gap-1.5">
			<span className="text-body font-semibold">{label}</span>
			<input
				ref={input}
				type="file"
				accept="image/*"
				aria-label={t("choose")}
				className="hidden"
				onChange={(event) => {
					void send(event.target.files?.[0]);
					// 同じ写真をもう一度選んでも動くように
					event.target.value = "";
				}}
			/>
			{image ? (
				<div className="flex flex-wrap items-center gap-3">
					<StorePicture image={image} className="size-24 rounded-m" />
					<div className="flex flex-wrap gap-2">
						<Button isBusy={isSending} onClick={choose}>
							{isSending ? t("sending") : t("replace")}
						</Button>
						<Button variant="quiet" onClick={() => setIsChoosingFocal(true)}>
							{t("changeFocal")}
						</Button>
						<Button
							variant="quiet"
							onClick={() => {
								setWarnings([]);
								onChange(null);
							}}>
							{t("detach")}
						</Button>
					</div>
				</div>
			) : (
				<Button
					isBusy={isSending}
					icon={<ImagePlus aria-hidden className="size-5" />}
					onClick={choose}
					className="w-fit">
					{isSending ? t("sending") : t("choose")}
				</Button>
			)}
			{warnings.length > 0 && (
				<p className="text-note text-warn">{warnings.map((warning) => t(`warn_${warning}`)).join("、")}</p>
			)}
			{error && (
				<p role="alert" className="text-note font-semibold text-danger">
					{error}
				</p>
			)}
			{image && (
				<Dialog
					isOpen={isChoosingFocal}
					onClose={() => setIsChoosingFocal(false)}
					title={t("focalTitle")}
					footer={
						<Button variant="primary" onClick={() => setIsChoosingFocal(false)}>
							{t("focalDone")}
						</Button>
					}>
					<FocalPicker
						image={image}
						focal={image.focal}
						onChange={(focal) => onChange({ ...image, focal, path: withFocal(image.path, focal) })}
					/>
				</Dialog>
			)}
		</div>
	);
}
