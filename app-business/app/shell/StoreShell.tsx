import { useMemo, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { attentionOf } from "../features/inbox/attention";
import { cx } from "../lib/cx";
import { useT, type Translate } from "../lib/i18n";
import { useStore } from "../lib/store";
import { navMessages, permissionMessages } from "../nav/messages";
import {
	findScreen,
	isClosedFeature,
	screenPath,
	tabsOf,
	visibleSections,
	type Access,
	type Screen,
} from "../nav/screens";
import { useLedgerDay, useNow, useSyncStatus, useToday } from "../offline";
import { EmptyState, LinkButton, LinkTabs, NoPermission, PageFrameContext, PageTitle, type PageFrame } from "../ui";
import { PhoneNav, Rail, useNavItems } from "./Rail";
import { ManagerGate } from "./ManagerGate";
import { useRail } from "./railState";
import { StaffGate } from "./StaffGate";
import { DemoStrip, StatusStrip } from "./StatusStrip";
import { SyncNotices } from "./SyncNotices";
import { TopBar } from "./TopBar";
import { useDeviceHeartbeat } from "./useDeviceHeartbeat";
import { useSettledDown } from "./useSettledDown";

/** 店舗の画面の枠。上部バー・左の移動・知らせの帯・スマートフォンの下の移動。中身だけが画面ごとに替わる */
export function StoreShell({ children }: { children: ReactNode }) {
	const t = useT(navMessages);
	const { isDemo, store, can } = useStore();
	useDeviceHeartbeat();
	const { pathname, search } = useLocation();
	const screen = findScreen(pathname);
	const today = useToday();
	const { state } = useLedgerDay(today);
	// 時計は 1 秒ごとに動く。件数は 1 分ごとに数え直せば足りる
	const minute = Math.floor(useNow() / 60_000) * 60_000;
	const attention = useMemo(
		() => (state ? attentionOf(state, minute, { isToday: true, canSeat: can("seating:write") }).length : null),
		[state, minute, can],
	);
	const counts = useMemo(() => ({ inbox: attention ?? 0 }), [attention]);
	const items = useNavItems();
	const rail = useRail(screen?.section ?? null);
	const nav = { items, activeSection: screen?.section ?? null, counts };
	const root = `/app/${store.id}`;
	const canAdd = can("reservation:write");
	// 主ボタンの «予約を登録する» がある画面では、上部バーに同じボタンを並べない
	const hasOwnAdd = screen?.section === "home" || screen?.section === "ledger";
	return (
		// 左の移動の幅は CSS の変数で持つ。画面の下に固定する帯も、同じ幅から始まる
		<div data-rail={rail.isOpen ? "open" : "closed"} className="app-viewport flex flex-col">
			<PageTitle>{screen ? `${t(screen.label)} | ${store.name}` : store.name}</PageTitle>
			<a
				href="#main"
				className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-m focus:bg-surface focus:px-4 focus:py-3 focus:shadow-e2">
				{t("skipToContent")}
			</a>
			{isDemo && <DemoStrip />}
			<TopBar
				isRailOpen={rail.isOpen}
				attention={attention}
				addTo={canAdd && !hasOwnAdd ? `${root}/reservations/new` : undefined}>
				<div className="flex min-h-0 flex-1">
					<Rail {...nav} isOpen={rail.isOpen} onToggle={rail.toggle} hasHelp={!isDemo} />
					<div className="flex min-w-0 flex-1 flex-col">
						<StatusStrip />
						<SyncNotices />
						<main
							id="main"
							tabIndex={-1}
							className="relative min-h-0 flex-1 overflow-y-auto pb-nav outline-none md:pb-0">
							<ScreenGuard>{children}</ScreenGuard>
						</main>
					</div>
				</div>
			</TopBar>
			<PhoneNav {...nav} addTo={canAdd ? addOnPhone(root, pathname, search) : undefined} />
			<StaffGate />
			<ManagerGate />
		</div>
	);
}

/** スマートフォンでは、台帳の上に登録の画面を下から開く。台帳からは、表示中の画面と日付を引き継ぐ */
function addOnPhone(root: string, pathname: string, search: string): string {
	const ledger = `${root}/ledger`;
	if (pathname !== ledger && !pathname.startsWith(`${ledger}/`)) return `${ledger}?new=1`;
	const date = new URLSearchParams(search).get("date");
	return `${pathname}?${new URLSearchParams({ ...(date && { date }), new: "1" })}`;
}

/** 画面の上に並べるタブ。1 枚だけの区分・外枠を自分で描く画面・ほかの画面から開く画面には出さない */
function stripOf(screen: Screen, access: Access): Screen[] {
	if (screen.hasOwnFrame || screen.isHiddenFromTabs) return [];
	const tabs = tabsOf(screen.section, access);
	return tabs.length > 1 ? tabs : [];
}

/** 分析の画面の間で引き継ぐ条件。指標や内訳の選択は、画面ごとに違うので引き継がない */
function sharedFilters(search: string): string {
	const params = new URLSearchParams(search);
	const kept = new URLSearchParams();
	for (const name of ["range", "from", "to", "compare"]) {
		const value = params.get(name);
		if (value) kept.set(name, value);
	}
	return kept.size > 0 ? `?${kept}` : "";
}

/** 権限と通信の状態で、中身を出してよいかを決める。画面ごとに書かない */
function ScreenGuard({ children }: { children: ReactNode }) {
	const t = useT(navMessages);
	const permission = useT(permissionMessages);
	const { pathname, search } = useLocation();
	const { store, can, isSharedDevice, isDemo } = useStore();
	const { connection, sinceMs } = useSyncStatus();
	const isLineDown = connection === "line_down";
	const isDown = useSettledDown(isLineDown, sinceMs);
	/** つながっている間に開いた画面。切断後も中身を残す（入力途中の内容を失わない） */
	const [openedPath, setOpenedPath] = useState<string | null>(null);
	if (!isLineDown && openedPath !== pathname) setOpenedPath(pathname);
	const screen = findScreen(pathname);
	if (!screen) return children;
	const access: Access = { can, isSharedDevice, isDemo, features: store.features };
	if (isClosedFeature(screen, access)) return <EmptyState title={t("notFoundTitle")} body={t("notFoundBody")} />;
	if (screen.permission && !can(screen.permission)) {
		return <NoPermission permissionLabel={permission(screen.permission)} />;
	}
	if (isSharedDevice && !screen.isOnSharedDevice) {
		return isDemo ? (
			<EmptyState title={t("notInDemo")} action={<LinkButton to="/login?mode=signup">{t("demoLeave")}</LinkButton>} />
		) : (
			<EmptyState title={t("notOnSharedDevice")} body={t("notOnSharedDeviceBody")} />
		);
	}
	const isOpened = openedPath === pathname;
	const isUnavailable = isLineDown && !screen.worksOffline && (isDown || !isOpened);
	const notice = isUnavailable && (
		<EmptyState
			title={t("needsConnection")}
			body={t("needsConnectionBody")}
			action={<LinkButton to={`/app/${store.id}/ledger`}>{t("goToLedger")}</LinkButton>}
		/>
	);
	if (isUnavailable && !isOpened) return notice;
	return (
		<PageFrameContext value={frameOf({ screen, access, t, root: `/app/${store.id}`, storeId: store.id, search })}>
			{notice}
			<div hidden={isUnavailable} className="contents">
				{children}
			</div>
		</PageFrameContext>
	);
}

/** 題の上の階層と、題の下の区分のタブ */
export function frameOf({
	screen,
	access,
	t,
	root,
	storeId,
	search = "",
}: {
	screen: Screen;
	access: Access;
	t: Translate<keyof (typeof navMessages)["ja"]>;
	/** ホームの URL */
	root: string;
	storeId: string;
	search?: string;
}): PageFrame {
	const home = { label: t("home"), to: root };
	if (screen.section === "home") return { crumbs: [home] };
	const tabs = stripOf(screen, access);
	const { section, screen: first } = visibleSections(access).find((one) => one.section.key === screen.section) ?? {};
	return {
		crumbs: [
			home,
			...(section && first && t(section.label) !== t(screen.label)
				? [{ label: t(section.label), to: first === screen ? undefined : screenPath(first, storeId) }]
				: []),
		],
		tabs: tabs.length > 0 && (
			<LinkTabs
				label={t("sectionNav")}
				// 10 項目ある店舗の設定も、1440px で端が切れずに並ぶ間隔にする
				className={cx("no-print mb-4 h-tap shrink-0 border-b border-line", tabs.length > 9 && "md:gap-7")}
				items={tabs.map((tab) => ({
					to: screenPath(tab, storeId) + (screen.section === "insights" ? sharedFilters(search) : ""),
					label: t(tab.label),
					isActive: tab === screen,
				}))}
			/>
		),
	};
}
