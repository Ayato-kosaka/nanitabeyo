import { useMemo, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { navMessages, permissionMessages } from "../nav/messages";
import { findScreen, isClosedFeature, screenPath, tabsOf, type Access } from "../nav/screens";
import { useLedgerDay, useSyncStatus, useToday } from "../offline";
import { EmptyState, LinkButton, LinkTabs, NoPermission, PageTitle } from "../ui";
import { PhoneNav, Rail } from "./Rail";
import { ManagerGate } from "./ManagerGate";
import { StaffGate } from "./StaffGate";
import { DemoStrip, StatusStrip } from "./StatusStrip";
import { SyncNotices } from "./SyncNotices";
import { TopBar } from "./TopBar";
import { useDeviceHeartbeat } from "./useDeviceHeartbeat";
import { useSettledDown } from "./useSettledDown";

/** 店の画面の枠。左の移動・上の帯・知らせの帯・スマホの下の移動。中身だけが画面ごとに替わる */
export function StoreShell({ children }: { children: ReactNode }) {
	const t = useT(navMessages);
	const { isDemo, store } = useStore();
	useDeviceHeartbeat();
	const { pathname } = useLocation();
	const screen = findScreen(pathname);
	const { state } = useLedgerDay(useToday());
	const openCount = useMemo(
		() => Object.values(state?.inbox ?? {}).filter((item) => item.status === "open").length,
		[state?.inbox],
	);
	const counts = { inbox: openCount };
	return (
		<div className="app-viewport flex flex-col">
			<PageTitle>{screen ? `${t(screen.label)} | ${store.name}` : store.name}</PageTitle>
			<a
				href="#main"
				className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-m focus:bg-surface focus:px-4 focus:py-3 focus:shadow-e2">
				{t("skipToContent")}
			</a>
			{isDemo && <DemoStrip />}
			<div className="flex min-h-0 flex-1">
				<Rail activeSection={screen?.section ?? null} counts={counts} />
				<div className="flex min-w-0 flex-1 flex-col">
					<TopBar>
						<StatusStrip />
						<SyncNotices />
						<main
							id="main"
							tabIndex={-1}
							className="relative min-h-0 flex-1 overflow-y-auto pb-nav outline-none md:pb-0">
							<ScreenGuard>{children}</ScreenGuard>
						</main>
					</TopBar>
				</div>
			</div>
			<PhoneNav activeSection={screen?.section ?? null} counts={counts} />
			<StaffGate />
			<ManagerGate />
		</div>
	);
}

/** 権限と通信の状態で、中身を出してよいかを決める。画面ごとに書かない */
function ScreenGuard({ children }: { children: ReactNode }) {
	const t = useT(navMessages);
	const permission = useT(permissionMessages);
	const { pathname } = useLocation();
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
	const tabs = tabsOf(screen.section, access);
	return (
		<>
			{notice}
			<div hidden={isUnavailable} className="contents">
				{!screen.hasOwnFrame && !screen.isHiddenFromTabs && tabs.length > 1 && (
					<LinkTabs
						label={t("sectionNav")}
						className="no-print sticky top-0 z-10 h-tool border-b border-line bg-surface px-1"
						items={tabs.map((tab) => ({
							to: screenPath(tab, store.id),
							label: t(tab.label),
							isActive: tab === screen,
						}))}
					/>
				)}
				{children}
			</div>
		</>
	);
}
