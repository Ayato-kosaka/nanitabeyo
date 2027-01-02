import { useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { cx } from "../lib/cx";
import { useT, type Translate } from "../lib/i18n";
import { useStore } from "../lib/store";
import { navMessages, permissionMessages } from "../nav/messages";
import {
	findScreen,
	isClosedFeature,
	isClosedOnDevice,
	screenPath,
	SECTIONS,
	tabsOf,
	visibleSections,
	type Access,
	type Screen,
} from "../nav/screens";
import { useSyncStatus } from "../offline";
import { EmptyState, LinkButton, LinkTabs, NoPermission, PageFrameContext, type PageFrame } from "../ui";
import { StoreFrame } from "./StoreFrame";
import { useDeviceHeartbeat } from "./useDeviceHeartbeat";
import { useSettledDown } from "./useSettledDown";

type NavText = Translate<keyof (typeof navMessages)["ja"]>;

/** 店舗の画面。枠（上部バーと左の移動）の中に、権限と通信の状態で出してよい中身だけを出す */
export function StoreShell({ children }: { children: ReactNode }) {
	const t = useT(navMessages);
	const { store } = useStore();
	useDeviceHeartbeat();
	const screen = findScreen(useLocation().pathname);
	return (
		<StoreFrame title={screen ? `${t(screen.label)} | ${store.name}` : store.name}>
			<ScreenGuard>{children}</ScreenGuard>
		</StoreFrame>
	);
}

/** 画面の上に並べるタブ。1 枚だけの区分・外枠を自分で描く画面・ほかの画面から開く画面には出さない */
function stripOf(screen: Screen, access: Access): Screen[] {
	if (screen.hasOwnFrame || screen.isHiddenFromTabs) return [];
	const tabs = tabsOf(screen.section, access);
	return tabs.length > 1 ? tabs : [];
}

/** 画面を開く場所。上のタブに無い画面（詳細・作成など）は、左の移動の項目だけを示す */
function placeOf(screen: Screen, t: NavText): string {
	const section = t(SECTIONS.find(({ key }) => key === screen.section)!.label);
	const label = t(screen.label);
	return screen.isHiddenFromTabs || section === label
		? t("placeOfSection", { section })
		: t("placeOfScreen", { section, screen: label });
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
	// 共用の端末では、権限を付けても開けない。権限の付与を依頼する案内より先に、操作する端末を示す (#2397)
	if (isClosedOnDevice(screen, access)) {
		return isDemo ? (
			<EmptyState title={t("notInDemo")} action={<LinkButton to="/login?mode=signup">{t("demoLeave")}</LinkButton>} />
		) : (
			<EmptyState
				title={t("notOnSharedDevice", { screen: t(screen.label) })}
				body={t("notOnSharedDeviceBody", { place: placeOf(screen, t) })}
				action={<LinkButton to={`/app/${store.id}/ledger`}>{t("goToLedger")}</LinkButton>}
			/>
		);
	}
	if (screen.permission && !can(screen.permission)) {
		return <NoPermission permissionLabel={permission(screen.permission)} />;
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
	t: NavText;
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
				className={cx("no-print mb-4 shrink-0 border-b border-line", tabs.length > 9 && "md:gap-7")}
				items={tabs.map((tab) => ({
					to: screenPath(tab, storeId) + (screen.section === "insights" ? sharedFilters(search) : ""),
					label: t(tab.label),
					isActive: tab === screen,
				}))}
			/>
		),
	};
}
