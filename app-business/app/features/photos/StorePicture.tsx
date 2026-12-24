import type { StoreImage } from "@shared/domain/storeImage";
import { cx } from "../../lib/cx";

/** 店の写真 1 枚。切り取られても «見せたい所» が残る。大きさは className で決める */
export function StorePicture({
	image,
	size = "thumb",
	alt = "",
	className,
}: {
	image: StoreImage;
	size?: "thumb" | "medium" | "full";
	alt?: string;
	className?: string;
}) {
	const url = { thumb: image.thumbUrl, medium: image.mediumUrl, full: image.fullUrl }[size];
	return (
		<img
			src={url}
			alt={alt}
			loading="lazy"
			decoding="async"
			draggable={false}
			style={{ objectPosition: `${image.focal.x}% ${image.focal.y}%` }}
			className={cx("bg-surface-2 object-cover", className)}
		/>
	);
}
