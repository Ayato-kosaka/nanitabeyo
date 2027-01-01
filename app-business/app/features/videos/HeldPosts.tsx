import type { StoreVideo } from "@shared/contracts/storeVideos";
import { useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, ConfirmDialog, LinkButton, List, Section, showToast } from "../../ui";
import { videoMessages } from "./messages";
import { OriginalLink, PostPicture } from "./PostTile";
import type { HiddenReason } from "./status";
import type { Videos } from "./useVideos";

export type HeldPost = { video: StoreVideo; reason: Exclude<HiddenReason, "pending">; name: string };

/** 店舗が追加した投稿のうち、お客様に表示していないもの。1 件ごとに、理由と次の操作を示す */
export function HeldPosts({
	posts,
	videos,
	onChooseDish,
}: {
	posts: readonly HeldPost[];
	videos: Videos;
	onChooseDish: (video: StoreVideo) => void;
}) {
	const t = useT(videoMessages);
	const { store } = useStore();
	const { pathname } = useLocation();
	const [removing, setRemoving] = useState<HeldPost | null>(null);
	const remove = async ({ video }: HeldPost) => {
		setRemoving(null);
		if ((await videos.send("DELETE", `/videos/${video.id}`)).ok) showToast({ message: t("removed") });
	};
	// 本人確認の前は、次の操作を終えてもお客様に表示しない
	const then = t(videos.data?.canPublish ? "thenShown" : "thenVerified");
	const reasonOf = ({ video, reason, name }: HeldPost) =>
		reason === "no_category"
			? `${t("held_no_category")}${video.menuItemIds.length > 0 ? t("held_no_category_item", { name, then }) : t("held_no_category_none", { then })}`
			: t(`held_${reason}`, { then });
	const actionOf = ({ video, reason, name }: HeldPost): ReactNode => {
		const label = (key: "chooseDish" | "setCategory" | "openDish") => t("heldAction", { name, action: t(key) });
		const choose = (
			<Button aria-label={label("chooseDish")} onClick={() => onChooseDish(video)}>
				{t("chooseDish")}
			</Button>
		);
		const toDish = (key: "setCategory" | "openDish") => (
			<LinkButton aria-label={label(key)} to={`/app/${store.id}/menus/${video.menuItemIds[0]}`}>
				{t(key)}
			</LinkButton>
		);
		switch (reason) {
			case "item_deleted":
				return choose;
			case "no_category":
				return video.menuItemIds.length > 0 ? toDish("setCategory") : choose;
			case "dish_hidden":
				return toDish("openDish");
			case "stopped":
				return (
					<LinkButton to="/app/help" state={{ from: pathname.replace(/[0-9a-f-]{36}/gi, ":id") }}>
						{t("contact")}
					</LinkButton>
				);
			default:
				return null;
		}
	};
	return (
		<Section title={t("heldTitle")} aside={<Count value={posts.length} />}>
			<List label={t("heldTitle")}>
				{posts.map((post) => {
					const action = actionOf(post);
					return (
						<li key={post.video.id} className="grid grid-cols-[5rem_minmax(0,1fr)] gap-x-3 gap-y-1 py-3.5">
							<PostPicture post={post.video} className="aspect-4/5 self-start sm:row-span-2" />
							<div className="flex min-w-0 flex-col items-start gap-1">
								<h3 className="text-body font-semibold [overflow-wrap:anywhere]">{post.name}</h3>
								<p className="max-w-[60ch] text-body text-ink-2">{reasonOf(post)}</p>
								<OriginalLink post={post.video} />
							</div>
							{/* 幅の狭い画面では、2 つの操作が 1 行に収まるように、写真の下から始める */}
							<div className="col-span-2 flex flex-wrap gap-2 sm:col-span-1 sm:col-start-2">
								{action}
								<Button
									variant="quiet"
									className={cx("text-danger!", !action && "-ml-3.5")}
									aria-label={t("removeN", { name: post.name })}
									onClick={() => setRemoving(post)}>
									{t("remove")}
								</Button>
							</div>
						</li>
					);
				})}
			</List>
			<ConfirmDialog
				isOpen={removing !== null}
				onClose={() => setRemoving(null)}
				onConfirm={() => removing && void remove(removing)}
				title={t("removeTitle")}
				body={t(removing?.video.draftReason ? "removeBodyHeld" : "removeBody")}
				confirmLabel={t("remove")}
			/>
		</Section>
	);
}

/** 見出しに添える件数 */
export function Count({ value }: { value: number }) {
	const t = useT(videoMessages);
	return <span className="text-body text-ink-3 tabular-nums">{t("count", { n: value })}</span>;
}
