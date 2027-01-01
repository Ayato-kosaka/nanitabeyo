import type { VideoPreview } from "@shared/contracts/storeVideos";
import { Link2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { Badge, Button, Dialog, Field, IconButton, Input, Notice } from "../../ui";
import { videoMessages } from "../videos/messages";
import { PostPicture } from "../videos/PostTile";
import { usePostPreview } from "../videos/usePostPreview";
import { menuMessages } from "./messages";

/** SNS の投稿を、写真・動画と同じ欄から追加する。料理の保存と同時に登録する */
export function SnsPostButton({ onAdd }: { onAdd: (post: VideoPreview) => void }) {
	const t = useT(menuMessages);
	const text = useT(videoMessages);
	const [isOpen, setIsOpen] = useState(false);
	const [url, setUrl] = useState("");
	const [found, setFound] = useState<VideoPreview | null>(null);
	const { check, isBusy, error } = usePostPreview();
	const close = () => {
		setIsOpen(false);
		setUrl("");
		setFound(null);
	};
	const submit = async () => setFound(await check(url));
	return (
		<>
			<Button icon={<Link2 aria-hidden className="size-4" />} onClick={() => setIsOpen(true)}>
				{t("snsAdd")}
			</Button>
			<Dialog
				isOpen={isOpen}
				onClose={close}
				title={t("snsTitle")}
				footer={
					found ? (
						<Button
							variant="primary"
							onClick={() => {
								onAdd(found);
								close();
							}}>
							{t("snsUse")}
						</Button>
					) : (
						<Button variant="primary" isBusy={isBusy} onClick={() => void submit()}>
							{text("check")}
						</Button>
					)
				}>
				{found ? (
					<div className="flex flex-col gap-3">
						<div className="flex gap-3">
							<PostPicture post={found} className="aspect-9/16 w-20 shrink-0" />
							<div className="flex min-w-0 flex-1 flex-col items-start gap-1">
								<span className="flex flex-wrap gap-1.5">
									<Badge>{text(`provider_${found.provider}`)}</Badge>
								</span>
								{found.title && <p className="line-clamp-3 text-body [overflow-wrap:anywhere]">{found.title}</p>}
								{found.authorName && (
									<p className="text-note [overflow-wrap:anywhere] text-ink-3">
										{t("snsOther", { name: found.authorName })}
									</p>
								)}
								<Button variant="quiet" className="-ml-4" onClick={() => setFound(null)}>
									{text("change")}
								</Button>
							</div>
						</div>
						<p className="text-note text-ink-2">{t(found.isAdded ? "snsAddedBefore" : "snsAdded")}</p>
						{found.playback === "not_playable" && <Notice tone="warn">{t("snsNotPlayable")}</Notice>}
						{!found.isConfirmed && <Notice tone="warn">{text("unconfirmed")}</Notice>}
					</div>
				) : (
					<Field label={text("url")} hint={text("urlHint")} error={error}>
						<Input
							type="url"
							inputMode="url"
							autoComplete="off"
							value={url}
							placeholder={text("urlPlaceholder")}
							onChange={(event) => setUrl(event.target.value)}
							onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && void submit()}
						/>
					</Field>
				)}
			</Dialog>
		</>
	);
}

/** 追加できなかった投稿を示すときの、移動先 */
export const PENDING_POSTS_ID = "dish-pending-posts";
/** 保存時に追加する投稿。hasFailed は、すべてが直前の保存で追加できなかった投稿の場合 */
export function PendingPosts({
	posts,
	hasFailed,
	onRemove,
}: {
	posts: readonly VideoPreview[];
	hasFailed: boolean;
	onRemove: (url: string) => void;
}) {
	const t = useT(menuMessages);
	const text = useT(videoMessages);
	const list = useRef<HTMLUListElement>(null);
	const count = useRef(posts.length);
	// 追加した投稿が画面の外にあると、追加できたことが分からない
	useEffect(() => {
		if (posts.length > count.current) list.current?.lastElementChild?.scrollIntoView({ block: "nearest" });
		count.current = posts.length;
	}, [posts.length]);
	if (posts.length === 0) return null;
	const title = t(hasFailed ? "snsFailed" : "snsPending");
	return (
		<section id={PENDING_POSTS_ID} aria-label={title} className="flex flex-col gap-2 border-t border-line pt-3">
			<h3 className={cx("text-note font-semibold", hasFailed && "text-danger")}>{title}</h3>
			<ul ref={list} className="flex flex-col gap-2">
				{posts.map((post) => (
					<li key={post.url} className="flex items-center gap-3">
						<PostPicture post={post} className="aspect-9/16 w-9 shrink-0 !rounded-s [&_svg]:size-4" />
						<span className="flex min-w-0 flex-1 flex-col">
							<span className="truncate text-body">{post.title ?? post.url}</span>
							<span className="flex items-center gap-1.5 text-note text-ink-3">
								{text(`provider_${post.provider}`)}
							</span>
						</span>
						<IconButton label={t("snsRemove")} onClick={() => onRemove(post.url)}>
							<X aria-hidden className="size-5" />
						</IconButton>
					</li>
				))}
			</ul>
		</section>
	);
}
