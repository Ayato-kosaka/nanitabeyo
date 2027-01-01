import type { GuestPost } from "@shared/contracts/storeVideos";
import { ExternalLink, Play } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { videoMessages } from "./messages";

type Post = Pick<GuestPost, "thumbnailUrl" | "provider">;

/** 投稿の縦長の画像。SNS の画像は時間が経つと開けなくなるので、開けないときは SNS の名前を出す */
export function PostPicture({ post, className }: { post: Post; className?: string }) {
	const t = useT(videoMessages);
	const [isBroken, setIsBroken] = useState(false);
	return (
		<span className={cx("relative block overflow-hidden rounded-m bg-surface-3", className)}>
			{post.thumbnailUrl && !isBroken ? (
				<img
					src={post.thumbnailUrl}
					alt=""
					loading="lazy"
					decoding="async"
					// SNS の画像は、参照元が付いていると断られる
					referrerPolicy="no-referrer"
					onError={() => setIsBroken(true)}
					className="size-full object-cover"
				/>
			) : (
				<span className="flex size-full flex-col items-center justify-center gap-1 text-note text-ink-3">
					<Play aria-hidden className="size-6" />
					{post.provider && t(`provider_${post.provider}`)}
				</span>
			)}
		</span>
	);
}

/** 投稿の SNS の名前と、元の投稿へのリンク */
export function OriginalLink({ post }: { post: Pick<GuestPost, "provider" | "url"> }) {
	const t = useT(videoMessages);
	return (
		<span className="flex flex-wrap items-center gap-x-3 text-note text-ink-3">
			{t(post.provider ? `provider_${post.provider}` : "fromApp")}
			{post.url && (
				<a
					href={post.url}
					target="_blank"
					rel="noreferrer"
					className="inline-flex min-h-tap items-center gap-1 font-semibold text-ink underline">
					{t("openOriginal")}
					<ExternalLink aria-hidden className="size-4" />
				</a>
			)}
		</span>
	);
}

/** 一覧の 1 件。絵の全体が押せる */
export function PostTile({
	post,
	label,
	onOpen,
	children,
}: {
	post: Post;
	label: string;
	onOpen: () => void;
	children: ReactNode;
}) {
	return (
		<li className="flex min-w-0 flex-col gap-1.5">
			<button type="button" aria-label={label} onClick={onOpen} className="rounded-m">
				<PostPicture post={post} className="aspect-4/5 w-full" />
			</button>
			{children}
		</li>
	);
}
export const POST_GRID = "grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6";
