import { cx } from "../../lib/cx";

/** 料理の写真。動画には再生の三角を付ける。写真が無い投稿は、灰色の面のまま */
export const Photo = ({
	dish: { thumbnailUrl, mediaType },
	className,
	isLarge = false,
}: {
	dish: { thumbnailUrl: string | null; mediaType: "image" | "video" };
	className: string;
	isLarge?: boolean;
}) => (
	<span className={cx("relative block shrink-0 overflow-hidden bg-surface-3", className)}>
		{thumbnailUrl && <img src={thumbnailUrl} alt="" loading="lazy" className="size-full object-cover" />}
		{mediaType === "video" && (
			<svg
				aria-hidden
				viewBox="0 0 24 24"
				className={cx("absolute", isLarge ? "right-2 bottom-2 size-6" : "right-1 bottom-1 size-4.5")}>
				<circle cx="12" cy="12" r="12" fill="var(--on-photo-scrim)" />
				<path d="M9.500 7v10l8-5z" fill="var(--on-photo)" />
			</svg>
		)}
	</span>
);
