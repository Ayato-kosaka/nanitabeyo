import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { navMessages } from "../nav/messages";
import { useLedger } from "../offline";
import { Badge, Button, Dialog, Menu } from "../ui";
import { shellMessages } from "./messages";

/** 店の切替。同じ画面・同じ日付のまま店だけが替わる（本部が各店の同じ画面を順に見る） */
export function StoreSwitcher() {
	const t = useT(navMessages);
	const shell = useT(shellMessages);
	const { store, stores, isSharedDevice } = useStore();
	const ledger = useLedger();
	const navigate = useNavigate();
	const { pathname, search } = useLocation();
	const [blockedCount, setBlockedCount] = useState(0);
	const name = <span className="min-w-0 truncate text-body font-bold">{store.name}</span>;
	const status = store.status === "unverified" && <Badge tone="warn">{t("verify")}</Badge>;

	// 共用の端末は 1 つの店に結び付いている。1 店だけの人にも、押しても意味の無い一覧を出さない
	if (isSharedDevice || stores.length < 2) {
		return (
			<div className="flex min-w-0 items-center gap-2 px-1">
				{name}
				{status}
			</div>
		);
	}
	const switchTo = async (storeId: string) => {
		if (storeId === store.id) return;
		if (ledger.status.get().pendingCount > 0) await ledger.requestSync();
		const { pendingCount } = ledger.status.get();
		if (pendingCount > 0) {
			setBlockedCount(pendingCount);
			return;
		}
		// 予約や顧客の ID は店ごとに違うので、1 件を開いていたら一覧まで戻る
		const rest = pathname
			.split("/")
			.slice(3)
			.filter((part, index) => index === 0 || !/[0-9a-f-]{16,}/i.test(part))
			.join("/");
		void navigate(`/app/${storeId}${rest ? `/${rest}` : ""}${search}`);
	};
	const organizations = [...new Set(stores.map((item) => item.organizationName))];
	return (
		<>
			<Menu
				label={t("switchStore")}
				groups={organizations.map((organization) => ({
					heading: organizations.length > 1 ? organization : undefined,
					items: stores
						.filter((item) => item.organizationName === organization)
						.map((item) => ({
							key: item.id,
							label: item.name,
							description: item.openInboxCount > 0 ? `${t("inbox")} ${item.openInboxCount}` : undefined,
							isChecked: item.id === store.id,
							onSelect: () => void switchTo(item.id),
						})),
				}))}
				trigger={
					<button
						type="button"
						aria-label={`${store.name} ${t("switchStore")}`}
						className="flex min-h-tap min-w-0 items-center gap-1.5 rounded-m px-2 hover-fine:bg-surface-2">
						{name}
						<ChevronDown aria-hidden className="size-4 shrink-0 text-ink-3" />
						{status}
					</button>
				}
			/>
			<Dialog
				isOpen={blockedCount > 0}
				onClose={() => setBlockedCount(0)}
				title={shell("switchBlockedTitle", { n: blockedCount })}
				footer={
					<Button variant="primary" onClick={() => setBlockedCount(0)}>
						{shell("understood")}
					</Button>
				}>
				<p className="text-body">{shell("switchBlockedBody")}</p>
			</Dialog>
		</>
	);
}
