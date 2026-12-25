import type { MenuList, MenuSummary } from "@shared/contracts/menus";
import { MENU_STATUSES, type MenuStatus } from "@shared/domain/menu";
import { MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { useMenuAccess, useMenuActions, useMenus } from "../../../features/menus/api";
import { CreateMenuSheet } from "../../../features/menus/CreateMenuSheet";
import { menuMessages } from "../../../features/menus/messages";
import { periodText } from "../../../features/menus/period";
import { useWhen } from "../../../features/menus/text";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import {
	Badge,
	Button,
	EmptyState,
	ErrorState,
	IconButton,
	LinkButton,
	Menu,
	Notice,
	Page,
	Section,
	showToast,
	SkeletonRows,
	type MenuItem,
} from "../../../ui";

export default function MenusScreen() {
	const t = useT(menuMessages);
	const { store } = useStore();
	const { canEdit, isDemo } = useMenuAccess();
	const menus = useMenus();
	const [isCreating, setIsCreating] = useState(false);
	const list = menus.data;
	const photosTo = `/app/${store.id}/menus/import`;
	return (
		<Page
			title={t("title")}
			lead={t("lead")}
			isDemo={isDemo}
			actions={
				canEdit &&
				list?.isLinked &&
				list.menus.length > 0 && (
					<>
						<LinkButton to={photosTo} className="max-sm:hidden">
							{t("fromPhoto")}
						</LinkButton>
						<Button variant="primary" onClick={() => setIsCreating(true)}>
							{t("create")}
						</Button>
					</>
				)
			}>
			{menus.error && !list ? (
				<ErrorState error={menus.error} onRetry={() => void menus.refetch()} />
			) : !list ? (
				<SkeletonRows />
			) : !list.isLinked ? (
				<EmptyState
					title={t("notLinkedTitle")}
					body={t("notLinkedBody")}
					action={<LinkButton to={`/app/${store.id}/verify`}>{t("toVerify")}</LinkButton>}
				/>
			) : (
				<div className="flex max-w-[860px] flex-col gap-6">
					{!list.canPublish && (
						<Notice tone="warn" action={<LinkButton to={`/app/${store.id}/verify`}>{t("toVerify")}</LinkButton>}>
							{t("notVerified")}
						</Notice>
					)}
					{list.menus.length === 0 ? (
						<EmptyState
							title={t("emptyTitle")}
							body={t("emptyBody")}
							action={
								canEdit && (
									<div className="flex flex-wrap justify-center gap-2">
										<Button variant="primary" onClick={() => setIsCreating(true)}>
											{t("create")}
										</Button>
										<LinkButton to={photosTo}>{t("fromPhoto")}</LinkButton>
									</div>
								)
							}
						/>
					) : (
						<>
							{/* スマートフォンの題の横には、主ボタン 1 つしか入らない */}
							{canEdit && (
								<LinkButton to={photosTo} className="w-fit sm:hidden">
									{t("fromPhoto")}
								</LinkButton>
							)}
							<Groups list={list} canEdit={canEdit} />
						</>
					)}
				</div>
			)}
			{list && (
				<CreateMenuSheet
					key={String(isCreating)}
					isOpen={isCreating}
					onClose={() => setIsCreating(false)}
					menus={list.menus}
				/>
			)}
		</Page>
	);
}

function Groups({ list, canEdit }: { list: MenuList; canEdit: boolean }) {
	const t = useT(menuMessages);
	return (
		<div>
			{MENU_STATUSES.map((status) => {
				const menus = list.menus.filter((menu) => menu.status === status);
				if (menus.length === 0) return null;
				return (
					<Section
						key={status}
						title={t(`status_${status}`)}
						description={status === "past" ? t("past_hint") : undefined}>
						<ul className="divide-y divide-line border-y border-line">
							{menus.map((menu) => (
								<MenuRow key={menu.id} menu={menu} menus={menus} all={list.menus} canEdit={canEdit} />
							))}
						</ul>
					</Section>
				);
			})}
		</div>
	);
}

function MenuRow({
	menu,
	menus,
	all,
	canEdit,
}: {
	menu: MenuSummary;
	/** 同じ見出しの中の並び */
	menus: readonly MenuSummary[];
	all: readonly MenuSummary[];
	canEdit: boolean;
}) {
	const t = useT(menuMessages);
	const when = useWhen();
	const { store } = useStore();
	const { send } = useMenuActions();
	const facts: Record<MenuStatus, string> = {
		published: menu.lastPublishedMs === null ? "" : t("lastPublished", { when: when(menu.lastPublishedMs) }),
		scheduled: menu.publishAtMs === null ? "" : t("goesLive", { when: when(menu.publishAtMs) }),
		draft: t("edited", { when: when(menu.updatedMs) }),
		past: menu.lastPublishedMs === null ? "" : t("lastPublished", { when: when(menu.lastPublishedMs) }),
	};
	const swapWith = (other: MenuSummary | undefined) => {
		if (!other) return;
		const ids = all.map((row) => (row.id === menu.id ? other.id : row.id === other.id ? menu.id : row.id));
		void send("PUT", "/menus/order", { ids });
	};
	const setDeleted = (isDeleted: boolean) => send("PUT", `/menus/${menu.id}/deleted`, { isDeleted });
	const index = menus.indexOf(menu);
	const isShown = menu.status === "published" || menu.status === "scheduled";
	const operations: (MenuItem | false)[] = [
		{
			key: "copy",
			label: t("copy"),
			description: menu.status === "published" ? t("copyHint") : undefined,
			onSelect: () =>
				void send("POST", `/menus/${menu.id}/copy`, { id: crypto.randomUUID() }).then(
					(result) => result.ok && showToast({ message: t("copied", { name: menu.name }) }),
				),
		},
		index > 0 && { key: "up", label: t("moveUp"), onSelect: () => swapWith(menus[index - 1]) },
		index < menus.length - 1 && { key: "down", label: t("moveDown"), onSelect: () => swapWith(menus[index + 1]) },
		isShown && {
			key: "unpublish",
			label: t(menu.status === "published" ? "takeDown" : "cancelSchedule"),
			onSelect: () =>
				void send("POST", `/menus/${menu.id}/unpublish`).then((result) => {
					if (!result.ok) return;
					const isRepublishable = menu.status === "published";
					showToast({
						message: t("takenDown", { name: menu.name }),
						action: isRepublishable
							? { label: t("undo"), onPress: () => void send("POST", `/menus/${menu.id}/publish`, {}) }
							: undefined,
					});
				}),
		},
		!isShown && {
			key: "remove",
			label: t("remove"),
			isDanger: true,
			onSelect: () =>
				void setDeleted(true).then(
					(result) =>
						result.ok &&
						showToast({
							message: t("removed", { name: menu.name }),
							action: { label: t("undo"), onPress: () => void setDeleted(false) },
						}),
				),
		},
	];
	return (
		<li className="relative flex items-center gap-2 py-3 hover-fine:bg-surface-2">
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<Link
					to={`/app/${store.id}/menus/${menu.id}`}
					className="text-section font-bold after:absolute after:inset-0 after:content-['']">
					{menu.name}
				</Link>
				<span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-note text-ink-3">
					<Badge>{t(`kind_${menu.kind}`)}</Badge>
					<span>{t("items", { n: menu.itemCount })}</span>
					{menu.soldOutCount > 0 && (
						<span className="font-semibold text-danger">{t("soldOut", { n: menu.soldOutCount })}</span>
					)}
					{menu.unpricedCount > 0 && <span>{t("unpriced", { n: menu.unpricedCount })}</span>}
					{menu.uncategorizedCount > 0 && (
						<span className="font-semibold text-warn">{t("uncategorized", { n: menu.uncategorizedCount })}</span>
					)}
				</span>
				<span className="text-note text-ink-3">
					{[facts[menu.status], periodText(menu, t)].filter(Boolean).join(" ／ ")}
				</span>
			</div>
			{canEdit && (
				// 行ぜんぶがリンクなので、その上に重ねる
				<div className="relative z-1">
					<Menu
						label={t("moreFor", { name: menu.name })}
						align="end"
						trigger={
							<IconButton label={t("moreFor", { name: menu.name })}>
								<MoreHorizontal aria-hidden className="size-5" />
							</IconButton>
						}
						groups={[{ items: operations.filter((item): item is MenuItem => item !== false) }]}
					/>
				</div>
			)}
		</li>
	);
}
