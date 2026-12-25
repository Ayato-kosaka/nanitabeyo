import { Outlet, useLocation } from "react-router";
import type { BusinessPermission } from "@shared/domain/permissions";
import { useT } from "../../../lib/i18n";
import { useMe } from "../../../lib/store";
import { navMessages, permissionMessages } from "../../../nav/messages";
import { findScreen } from "../../../nav/screens";
import { AccountFrame, useLastStore } from "../../../shell/AccountFrame";
import { frameOf } from "../../../shell/StoreShell";
import { ErrorState, NoPermission, PageFrameContext, SkeletonRows } from "../../../ui";

/** 会社の画面。店舗をまたぐ。左の移動は、直前に開いていた店舗のもの */
export default function OrgLayout() {
	const t = useT(navMessages);
	const permission = useT(permissionMessages);
	const { pathname } = useLocation();
	const me = useMe();
	const store = useLastStore();
	if (!me.data) {
		return (
			<AccountFrame hasNav>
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
	const access = { can, isSharedDevice: false, isDemo: false };
	const root = store ? `/app/${store.id}` : "/app";
	return (
		<AccountFrame hasNav>
			<PageFrameContext value={screen ? frameOf({ screen, access, t, root, storeId: store?.id ?? "" }) : null}>
				{isAllowed ? <Outlet /> : <NoPermission permissionLabel={permission(screen!.permission!)} />}
			</PageFrameContext>
		</AccountFrame>
	);
}
