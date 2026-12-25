import { useMemo, useRef, type ReactNode } from "react";
import { useLocation } from "react-router";
import { attentionOf } from "../features/inbox/attention";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { navMessages } from "../nav/messages";
import { findScreen } from "../nav/screens";
import { useLedgerDay, useNow, useToday } from "../offline";
import { PageTitle } from "../ui";
import { ManagerGate } from "./ManagerGate";
import { PhoneNav, Rail, useNavItems } from "./Rail";
import { useRail } from "./railState";
import { StaffGate } from "./StaffGate";
import { DemoStrip, StatusStrip } from "./StatusStrip";
import { SyncNotices } from "./SyncNotices";
import { TopBar } from "./TopBar";
import { useScreenChange } from "./useScreenChange";

/**
 * 上部バー・左の移動・知らせの帯・スマートフォンの下の移動。中身だけが画面ごとに替わる。
 * 店舗の画面と、店舗の外の画面（会社・個人設定・ヘルプ）で、同じものを同じ位置に出す。
 */
export function StoreFrame({ title, children }: { title: string; children: ReactNode }) {
	const t = useT(navMessages);
	const { isDemo, store, can } = useStore();
	const { pathname, search } = useLocation();
	const screen = findScreen(pathname);
	const main = useRef<HTMLElement>(null);
	useScreenChange(main);
	const today = useToday();
	const { state } = useLedgerDay(today);
	// 時計は 1 秒ごとに動く。件数は 1 分ごとに数え直せば足りる
	const minute = Math.floor(useNow() / 60_000) * 60_000;
	const attention = useMemo(
		() => (state ? attentionOf(state, minute, { isToday: true }).length : null),
		[state, minute],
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
			<PageTitle>{title}</PageTitle>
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
							ref={main}
							id="main"
							tabIndex={-1}
							className="relative min-h-0 flex-1 overflow-y-auto pb-nav outline-none md:pb-0">
							{children}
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
