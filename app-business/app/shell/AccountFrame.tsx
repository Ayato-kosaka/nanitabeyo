import type { ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useT } from "../lib/i18n";
import { useSession } from "../lib/session";
import { readLastStore, StoreProvider, useMe, type StoreSummary } from "../lib/store";
import { navMessages } from "../nav/messages";
import { findScreen } from "../nav/screens";
import { LedgerProvider } from "../offline";
import { PageFrameContext, PageTitle } from "../ui";
import { Brand } from "./Rail";
import { StoreFrame } from "./StoreFrame";
import { AccountMenu } from "./TopBar";

const TITLE = "なに食べよ 店舗管理画面";

/**
 * 店舗の外の画面の枠。
 *
 * 【設計】会社・個人設定・通知・ヘルプ（hasNav）は店舗の画面から開くので、直前に開いていた店舗の
 * 上部バーと左の移動を、同じ内容・同じ位置で出す。店舗を選ぶ前の画面と、店舗を持たない利用者と
 * 共用端末には、サービス名と利用者だけの上部バーを出す。
 */
export function AccountFrame({ children, hasNav = false }: { children: ReactNode; hasNav?: boolean }) {
	const t = useT(navMessages);
	const session = useSession();
	const { data } = useMe();
	const { pathname } = useLocation();
	const store = useLastStore();
	if (hasNav && store && data && session.status === "signed_in") {
		const root = `/app/${store.id}`;
		return (
			<StoreProvider
				key={store.id}
				store={store}
				stores={data.stores}
				userId={session.userId}
				userName={data.user.name ?? session.email}
				isSharedDevice={false}>
				<LedgerProvider ownerId={session.userId}>
					<StoreFrame title={TITLE}>
						{findScreen(pathname) ? (
							children
						) : (
							<PageFrameContext value={{ crumbs: [{ label: t("home"), to: root }] }}>{children}</PageFrameContext>
						)}
					</StoreFrame>
				</LedgerProvider>
			</StoreProvider>
		);
	}
	return (
		<div data-rail="none" className="flex min-h-dvh flex-col">
			<PageTitle>{TITLE}</PageTitle>
			<header className="no-print z-20 flex h-bar shrink-0 items-center border-b border-line bg-surface">
				<Link to="/app" aria-label={t("home")} className="flex min-h-tap items-center md:pl-2">
					<Brand isWide />
				</Link>
				<div className="ml-auto flex h-bar items-center pr-2 md:pr-4 xl:pr-7">
					<AccountMenu />
				</div>
			</header>
			<main id="main" className="flex-1">
				{children}
			</main>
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
