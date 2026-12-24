import { Outlet, useLocation } from "react-router";
import type { BusinessPermission } from "@shared/domain/permissions";
import { useT } from "../../../lib/i18n";
import { readLastStore, useMe } from "../../../lib/store";
import { navMessages, permissionMessages } from "../../../nav/messages";
import { findScreen, screenPath, tabsOf } from "../../../nav/screens";
import { AccountFrame } from "../../../shell/AccountFrame";
import { ErrorState, LinkTabs, NoPermission, SkeletonRows } from "../../../ui";

/** 会社の画面。店をまたぐので、店の左の移動は出さない */
export default function OrgLayout() {
	const t = useT(navMessages);
	const permission = useT(permissionMessages);
	const { pathname } = useLocation();
	const me = useMe();
	const last = readLastStore();
	const backTo = { to: last ? `/app/${last}` : "/app", label: t("home") };
	if (!me.data) {
		return (
			<AccountFrame backTo={backTo}>
				<div className="p-gutter">
					{me.error ? <ErrorState error={me.error} onRetry={() => void me.refetch()} /> : <SkeletonRows />}
				</div>
			</AccountFrame>
		);
	}
	// 会社が 2 つある人は、どちらかでできれば開ける。どの会社の分かは画面の中で選ぶ
	const granted = new Set(me.data.organizations.flatMap((organization) => organization.permissions));
	const can = (item: BusinessPermission) => granted.has(item);
	const screen = findScreen(pathname);
	const isAllowed = !screen?.permission || can(screen.permission);
	const tabs = tabsOf("org", { can, isSharedDevice: false, isDemo: false });
	return (
		<AccountFrame backTo={backTo}>
			{tabs.length > 1 && (
				<LinkTabs
					label={t("sectionNav")}
					className="no-print sticky top-0 z-10 h-tool border-b border-line bg-surface px-1"
					items={tabs.map((tab) => ({ to: screenPath(tab, ""), label: t(tab.label), isActive: tab === screen }))}
				/>
			)}
			{/* 会社の画面には左と下のメニューが無いので、画面下に固定する保存のバーを、左端と下端にそろえる */}
			<div className="contents [--rail-w:0px] max-md:[&_.fixed]:bottom-0 max-md:[&_.fixed]:pb-[calc(0.625rem+env(safe-area-inset-bottom))]">
				{isAllowed ? <Outlet /> : <NoPermission permissionLabel={permission(screen!.permission!)} />}
			</div>
		</AccountFrame>
	);
}
