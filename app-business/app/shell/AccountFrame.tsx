import type { ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useT } from "../lib/i18n";
import { useSession } from "../lib/session";
import { readLastStore, useMe, type StoreSummary } from "../lib/store";
import { navMessages } from "../nav/messages";
import { findScreen, type Access } from "../nav/screens";
import { PageFrameContext, PageTitle } from "../ui";
import { Brand, navItemsOf, PhoneNav, Rail } from "./Rail";
import { useRail } from "./railState";
import { AccountMenu } from "./TopBar";

/**
 * 店舗の外の画面（会社・個人設定・通知・ヘルプ）の枠。
 *
 * 【設計】店舗の画面から開くので、直前に開いていた店舗の左の移動を同じ位置に出す。
 * 店舗を選ぶ前の画面と、店舗を持たない利用者には、左の移動を出さない（hasNav を渡さない）。
 */
export function AccountFrame({ children, hasNav = false }: { children: ReactNode; hasNav?: boolean }) {
	const t = useT(navMessages);
	const { pathname } = useLocation();
	const store = useLastStore();
	const section = findScreen(pathname)?.section ?? null;
	const rail = useRail(section);
	const isWithNav = hasNav && store !== null;
	const nav = isWithNav
		? { items: navItemsOf(accessOf(store), store.id), activeSection: section, counts: { inbox: store.openInboxCount } }
		: null;
	const root = store ? `/app/${store.id}` : "/app";
	const canAdd = store?.permissions.includes("reservation:write");
	return (
		<div
			data-rail={!nav ? "none" : rail.isOpen ? "open" : "closed"}
			className={nav ? "app-viewport flex flex-col" : "flex min-h-dvh flex-col"}>
			<PageTitle>なに食べよ 店舗管理画面</PageTitle>
			<header className="no-print z-20 flex h-bar shrink-0 items-center border-b border-line bg-surface">
				<Link
					to={nav ? root : "/app"}
					aria-label={t("home")}
					className={
						nav ? "flex h-full w-rail shrink-0 items-center max-md:hidden" : "flex min-h-tap items-center md:pl-2"
					}>
					<Brand
						isWide={!nav || rail.isOpen}
						className={nav ? "w-full max-xl:justify-center max-xl:px-0 max-xl:[&>:not(img)]:hidden" : undefined}
					/>
				</Link>
				{nav && (
					<Link to={root} className="flex min-h-tap min-w-0 items-center text-body font-bold text-ink-strong pl-gutter">
						<span className="truncate">{store!.name}</span>
					</Link>
				)}
				<div className="ml-auto flex h-bar items-center pr-2 md:pr-4 xl:pr-7">
					<AccountMenu />
				</div>
			</header>
			<div className={nav ? "flex min-h-0 flex-1" : "contents"}>
				{nav && <Rail {...nav} isOpen={rail.isOpen} onToggle={rail.toggle} />}
				<main
					id="main"
					className={nav ? "relative min-h-0 min-w-0 flex-1 overflow-y-auto pb-nav md:pb-0" : "flex-1"}>
					{nav && section === null ? (
						<PageFrameContext value={{ crumbs: [{ label: t("home"), to: root }] }}>{children}</PageFrameContext>
					) : (
						children
					)}
				</main>
			</div>
			{nav && <PhoneNav {...nav} addTo={canAdd ? `${root}/reservations/new` : undefined} />}
		</div>
	);
}

/** 直前に開いていた店舗。無ければ、先頭の店舗。共用端末では、店舗の外の画面に左の移動を出さない */
export function useLastStore(): StoreSummary | null {
	const session = useSession();
	const { data } = useMe();
	if (session.status !== "signed_in" || session.via === "device" || !data) return null;
	const last = readLastStore();
	return data.stores.find((store) => store.id === last) ?? data.stores[0] ?? null;
}
export const accessOf = (store: StoreSummary): Access => ({
	can: (permission) => store.permissions.includes(permission),
	isSharedDevice: false,
	isDemo: false,
	features: store.features,
});
