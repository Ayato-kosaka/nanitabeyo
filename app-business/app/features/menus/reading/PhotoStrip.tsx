import { MAX_READING_PHOTOS } from "@shared/contracts/menuReading";
import { ImagePlus, X } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { useT } from "../../../lib/i18n";
import { Button, IconButton } from "../../../ui";
import { photoMessages } from "../../photos/messages";
import { readingMessages } from "./messages";
import type { Reading } from "./useReading";

/** 写真を選ぶボタン。スマートフォンでは、そのままカメラも選べる */
export function PickButton({
	reading,
	isPrimary,
	children,
}: {
	reading: Reading;
	isPrimary?: boolean;
	children: ReactNode;
}) {
	const t = useT(readingMessages);
	const photoText = useT(photoMessages);
	const input = useRef<HTMLInputElement>(null);
	const dropped = reading.dropped > 0 && (
		<p role="alert" className="text-note font-semibold text-danger">
			{photoText("dropped", { n: reading.dropped, max: MAX_READING_PHOTOS })}
		</p>
	);
	if (reading.photos.length >= MAX_READING_PHOTOS) return dropped;
	return (
		<>
			<input
				ref={input}
				type="file"
				accept="image/*"
				multiple
				aria-label={t("pick")}
				className="hidden"
				onChange={(event) => {
					reading.add(event.target.files ?? []);
					// 同じ写真をもう一度選んでも動くように
					event.target.value = "";
				}}
			/>
			<Button
				variant={isPrimary ? "primary" : "secondary"}
				icon={<ImagePlus aria-hidden className="size-5" />}
				onClick={() => input.current?.click()}>
				{children}
			</Button>
			{dropped}
		</>
	);
}

/** 選んだ写真と、1 枚ずつの状態。失敗した 1 枚だけをやり直せる */
export function PhotoStrip({ reading }: { reading: Reading }) {
	const t = useT(readingMessages);
	const { photos, isReading } = reading;
	const done = photos.filter((photo) => photo.state === "done" || photo.state === "failed").length;
	return (
		<section aria-label={t("photos")} className="flex flex-col gap-3">
			{isReading && (
				<div className="flex flex-col gap-1.5">
					<p role="status" className="text-body font-semibold">
						{t("reading", { done, total: photos.length })}
					</p>
					<progress
						aria-label={t("state_reading")}
						value={done}
						max={photos.length}
						className="h-2 w-full max-w-[480px] accent-cta"
					/>
					<p className="text-note text-ink-3">{t("readingHint")}</p>
				</div>
			)}
			<ul className="divide-y divide-line border-y border-line">
				{photos.map((photo) => {
					const n = photo.page + 1;
					return (
						<li key={photo.id} className="flex items-center gap-3 py-2">
							{photo.url && (
								<img src={photo.url} alt="" className="size-14 shrink-0 rounded-s bg-surface-2 object-cover" />
							)}
							<div className="flex min-w-0 flex-1 flex-col">
								<span className="text-body font-semibold">{t("photo", { n })}</span>
								{photo.state === "failed" ? (
									<span role="alert" className="text-note font-semibold text-danger">
										{photo.error}
									</span>
								) : (
									<span className="text-note text-ink-3">{t(`state_${photo.state}`, { n: photo.itemCount ?? 0 })}</span>
								)}
								{(photo.problem || photo.warnings.length > 0) && (
									<span className="text-note text-warn">
										{photo.problem
											? t(`problem_${photo.problem}`)
											: photo.warnings.map((warning) => t(`warn_${warning}`)).join("、")}
									</span>
								)}
							</div>
							{photo.state === "failed" && <Button onClick={() => reading.retry(photo)}>{t("retry")}</Button>}
							{photo.state !== "reading" && (
								<IconButton label={t("removePhoto", { n })} onClick={() => reading.removePhoto(photo)}>
									<X aria-hidden className="size-5" />
								</IconButton>
							)}
						</li>
					);
				})}
			</ul>
		</section>
	);
}
