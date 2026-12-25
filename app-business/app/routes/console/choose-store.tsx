import { useState } from "react";
import { Navigate, useSearchParams } from "react-router";
import type { StoreToday } from "@shared/contracts/identity";
import { useStoresToday } from "../../features/org/api";
import { ClosedOrganizations } from "../../features/org/ClosedOrganizations";
import { LineDown } from "../../features/org/LineDown";
import { useTodayText } from "../../features/org/today";
import { defineMessages, useT } from "../../lib/i18n";
import { useSession } from "../../lib/session";
import { readLastStore, useMe } from "../../lib/store";
import { navMessages, roleMessages } from "../../nav/messages";
import { AccountFrame } from "../../shell/AccountFrame";
import { Badge, EmptyState, ErrorState, LinkButton, List, ListRow, SearchField, SkeletonRows } from "../../ui";

const messages = defineMessages(
	{
		title: "店舗を選択する",
		filter: "店舗名で検索",
		emptyTitle: "登録されている店舗はありません",
		emptyBody: "店舗を登録すると、台帳と店舗ページを利用できます。招待を受けた方は、招待のリンクを開いてください。",
		register: "店舗を登録する",
		tryDemo: "デモの台帳を開く",
		practice: "練習用",
		unverified: "本人確認前",
		paused: "休止中",
		closed: "閉店",
	},
	{
		title: "Choose a store",
		filter: "Search by store name",
		emptyTitle: "No stores yet",
		register: "Register a store",
		tryDemo: "Open the demo book",
	},
);

export default function ChooseStoreScreen() {
	const t = useT(messages);
	const nav = useT(navMessages);
	const role = useT(roleMessages);
	const session = useSession();
	const me = useMe();
	const [text, setText] = useState("");
	const [params] = useSearchParams();
	const stores = me.data?.stores ?? [];
	// 行き先が 1 つに決まる人には選ばせない。「すべての店」から来たとき（?all=1）だけは一覧を見せる
	const last = stores.find((store) => store.id === readLastStore()) ?? (stores.length === 1 ? stores[0] : undefined);
	const isChoosing = !last || params.has("all");
	const isDevice = session.status === "signed_in" && session.via === "device";
	// 共用端末の認証では使えない API。呼ぶと 401 になり、登録したばかりの端末に「ログインの期限切れ」が出る
	const today = useStoresToday(isChoosing && !isDevice && stores.length > 0);
	// 自分のアカウントでは、本日の状況をまとめたホームから始める。共用端末は、受付で使う予約台帳から始める
	if (!isChoosing) return <Navigate to={`/app/${last!.id}${isDevice ? "/ledger" : ""}`} replace />;
	const shown = stores.filter((store) => store.name.includes(text.trim()));
	return (
		<AccountFrame>
			<div className="mx-auto w-full max-w-form px-gutter py-8">
				{me.isPending ? (
					<SkeletonRows />
				) : !me.data ? (
					<ErrorState error={me.error} onRetry={() => void me.refetch()} />
				) : stores.length === 0 ? (
					<EmptyState
						title={t("emptyTitle")}
						body={t("emptyBody")}
						action={
							<div className="flex flex-col gap-2">
								<LinkButton to="/app/start">{t("register")}</LinkButton>
								<LinkButton variant="quiet" to="/app/demo/ledger">
									{t("tryDemo")}
								</LinkButton>
							</div>
						}
					/>
				) : (
					<div className="flex flex-col gap-4">
						<div className="flex items-center justify-between gap-3">
							<h1 className="text-title font-bold">{t("title")}</h1>
							{!isDevice && <LinkButton to="/app/start">{nav("addStore")}</LinkButton>}
						</div>
						<LineDown />
						{stores.length > 8 && <SearchField label={t("filter")} value={text} onChange={setText} />}
						<List label={t("title")}>
							{shown.map((store) => (
								<ListRow
									key={store.id}
									to={`/app/${store.id}`}
									title={
										<span className="flex flex-wrap items-center gap-2">
											{store.name}
											{store.status !== "active" && (
												<Badge tone={store.status === "unverified" ? "warn" : "neutral"}>{t(store.status)}</Badge>
											)}
										</span>
									}
									description={
										<StoreLine
											role={store.role && role(store.role)}
											today={today.data?.find((row) => row.storeId === store.id)}
											timeZone={store.timeZone}
										/>
									}
								/>
							))}
						</List>
					</div>
				)}
				{me.data && !isDevice && (
					<div className="pt-8 empty:hidden">
						<ClosedOrganizations />
					</div>
				)}
			</div>
		</AccountFrame>
	);
}

/** どの店を先に開くかを決める材料。今日の数が取れないあいだは、役割だけを出す */
function StoreLine({ role, today, timeZone }: { role: string | null; today?: StoreToday; timeZone: string }) {
	const text = useTodayText();
	const attention = today
		? [...text.attention(today), ...(today.webReception === "paused" ? [text.webLine(today, timeZone)] : [])]
		: [];
	return (
		<span className="flex flex-col">
			<span>{[role, today && text.guestsLine(today)].filter(Boolean).join("・")}</span>
			{attention.length > 0 && <span className="font-semibold text-alert">{attention.join("・")}</span>}
		</span>
	);
}
